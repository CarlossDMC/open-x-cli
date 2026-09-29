import type { AgentConfig } from "@open-x/daemon";
import type { DecisionLog } from "../log.js";
import type { AgentStore } from "../store.js";
import type { PostCandidate, XGateway } from "../types.js";
import { duplicationScore } from "./validation.js";

export interface PublishDeps {
  x: XGateway;
  store: AgentStore;
  log: DecisionLog;
  agent: AgentConfig;
  now: Date;
  dryRun: boolean;
}

export type PublishOutcome =
  | { status: "published"; candidate: PostCandidate }
  | { status: "dry-run"; candidate: PostCandidate }
  | { status: "waiting"; reason: string }
  | { status: "failed"; candidate: PostCandidate; reason: string };

const HOUR = 3_600_000;

/** Marks queued candidates older than the TTL as expired: news-driven posts go stale. */
export async function expireCandidates(deps: Pick<PublishDeps, "store" | "log" | "agent" | "now">): Promise<number> {
  const posts = await deps.store.loadPosts();
  let expired = 0;
  for (const post of posts) {
    if (post.status !== "queued" || deps.now.getTime() - Date.parse(post.createdAt) <= deps.agent.posts.candidateTtlHours * HOUR) continue;
    post.status = "expired";
    post.decidedAt = deps.now.toISOString();
    expired += 1;
    await deps.log.record("post-expired", `post/${post.id}`, `older than ${deps.agent.posts.candidateTtlHours}h`, post.scores.final);
  }
  if (expired > 0) await deps.store.savePosts(posts);
  return expired;
}

/** Why the queue may not publish right now, or null when it may. */
export function cadenceBlock(posts: PostCandidate[], agent: AgentConfig, now: Date): string | null {
  const published = posts.filter((post) => post.status === "published" && post.decidedAt).map((post) => Date.parse(post.decidedAt ?? ""));
  const last = Math.max(0, ...published);
  if (now.getTime() - last < agent.posts.minIntervalMinutes * 60_000) return `last post less than ${agent.posts.minIntervalMinutes} min ago`;
  if (published.filter((time) => now.getTime() - time < 24 * HOUR).length >= agent.posts.maxPerDay) return `${agent.posts.maxPerDay} posts in the last 24h`;
  return null;
}

async function publish(deps: PublishDeps, posts: PostCandidate[], candidate: PostCandidate): Promise<PublishOutcome> {
  if (deps.dryRun) return { status: "dry-run", candidate };
  try {
    const tweet = await deps.x.post(candidate.draft);
    candidate.status = "published";
    candidate.publishedUrl = tweet.url;
    candidate.decidedAt = deps.now.toISOString();
    await deps.store.savePosts(posts);
    await deps.log.record("post-published", `post/${candidate.id}`, tweet.url, candidate.scores.final);
    return { status: "published", candidate };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    candidate.status = "failed";
    candidate.decidedAt = deps.now.toISOString();
    await deps.store.savePosts(posts);
    await deps.log.record("post-skipped", `post/${candidate.id}`, `publish failed: ${reason.slice(0, 120)}`, candidate.scores.final);
    return { status: "failed", candidate, reason };
  }
}

/** Publishes the best queued candidate when auto-publishing is on and the cadence allows it. */
export async function publishDue(deps: PublishDeps): Promise<PublishOutcome> {
  await expireCandidates(deps);
  if (!deps.agent.posts.autoPublish) return { status: "waiting", reason: "auto-publish disabled; use `x posts publish <id>`" };
  const posts = await deps.store.loadPosts();
  const blocked = cadenceBlock(posts, deps.agent, deps.now);
  if (blocked) return { status: "waiting", reason: blocked };
  const published = posts.filter((post) => post.status === "published").slice(-20).map((post) => post.draft);
  const next = posts.filter((post) => post.status === "queued")
    .filter((post) => duplicationScore(post.draft, published) < deps.agent.scoring.post.duplicateSimilarity)
    .sort((a, b) => b.scores.final - a.scores.final)[0];
  if (!next) return { status: "waiting", reason: "editorial queue is empty" };
  return publish(deps, posts, next);
}

/** Explicit manual publication of one candidate; bypasses cadence but not the queue state. */
export async function publishCandidate(deps: PublishDeps, id: string): Promise<PublishOutcome> {
  const posts = await deps.store.loadPosts();
  const candidate = posts.find((post) => post.id === id);
  if (!candidate) throw new Error(`No post candidate ${id}`);
  if (candidate.status !== "queued") throw new Error(`Post candidate ${id} is ${candidate.status}`);
  return publish(deps, posts, candidate);
}

export async function skipCandidate(deps: Pick<PublishDeps, "store" | "log" | "now">, id: string): Promise<PostCandidate> {
  const posts = await deps.store.loadPosts();
  const candidate = posts.find((post) => post.id === id);
  if (!candidate) throw new Error(`No post candidate ${id}`);
  candidate.status = "skipped";
  candidate.decidedAt = deps.now.toISOString();
  await deps.store.savePosts(posts);
  await deps.log.record("post-skipped", `post/${id}`, "skipped manually", candidate.scores.final);
  return candidate;
}
