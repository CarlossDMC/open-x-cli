import { randomBytes } from "node:crypto";
import type { AgentConfig } from "@open-x/daemon";
import type { Llm } from "../llm.js";
import type { DecisionLog } from "../log.js";
import type { PromptContext } from "../prompt.js";
import type { Classification } from "../scoring/classify.js";
import { scorePost } from "../scoring/scores.js";
import type { AgentStore } from "../store.js";
import type { ContentItem, PostCandidate, SourceName } from "../types.js";
import { draftPost } from "./draft.js";
import { duplicationScore, normalizePostText, validatePostText } from "./validation.js";

export const POST_SOURCES: SourceName[] = ["trends", "timeline", "watchlist"];
/** At most this many classified items get a draft per run; drafting is the expensive step. */
const DRAFTS_PER_RUN = 2;
const RECENT_POSTS_COMPARED = 20;
const MAX_ITEM_AGE_HOURS = 48;

export interface PipelineDeps {
  llm: Llm;
  store: AgentStore;
  log: DecisionLog;
  agent: AgentConfig;
  context: PromptContext;
  now: Date;
}

const subject = (item: ContentItem): string => `@${item.tweet.author.handle}/${item.tweet.id}`;

export function recentPostTexts(posts: PostCandidate[]): string[] {
  return posts.filter((post) => post.status === "published" || post.status === "queued").slice(-RECENT_POSTS_COMPARED).map((post) => post.draft);
}

/** Collected posts the post flow has not evaluated yet, most liked first. */
export async function selectPostItems(deps: Pick<PipelineDeps, "store" | "agent" | "now">, collected: ContentItem[]): Promise<ContentItem[]> {
  const seen = new Set((await deps.store.loadSeen()).posts);
  return collected
    .filter((item) => POST_SOURCES.includes(item.source) && !seen.has(item.tweet.id))
    .filter((item) => !item.tweet.created_at || deps.now.getTime() - Date.parse(item.tweet.created_at) <= MAX_ITEM_AGE_HOURS * 3_600_000)
    .sort((a, b) => b.tweet.metrics.likes - a.tweet.metrics.likes)
    .slice(0, deps.agent.posts.maxItemsPerRun);
}

/**
 * trend/content → niche relevance → own angle → draft (with quality) → validation → duplication → editorial queue.
 * `items` come from selectPostItems and `classified` from classifyItems. Every item that stops early is logged with the
 * rule that stopped it; nothing is generated just to keep a cadence.
 */
export async function runPostPipeline(deps: PipelineDeps, items: ContentItem[], classified: Map<string, Classification>): Promise<PostCandidate[]> {
  const { agent, log, store } = deps;
  const now = deps.now;
  const rules = agent.scoring.post;
  if (items.length === 0) return [];
  const seen = await store.loadSeen();
  await store.saveSeen({ ...seen, posts: [...seen.posts, ...items.map((item) => item.tweet.id)] });

  const promising: Array<{ item: ContentItem; relevance: number; originality: number; angle: string; topic: string }> = [];
  for (const item of items) {
    const entry = classified.get(item.tweet.id);
    if (!entry) continue;
    if (entry.relevance < rules.minRelevance) {
      await log.record("trend-skipped", subject(item), "relevance too low", entry.relevance, { topic: entry.topic });
    } else if (!entry.angle.trim() || entry.originality < rules.minOriginality) {
      await log.record("post-skipped", subject(item), "no original angle", entry.originality, { topic: entry.topic });
    } else {
      promising.push({ item, relevance: entry.relevance, originality: entry.originality, angle: entry.angle, topic: entry.topic });
    }
  }
  const weights = rules.weights;
  promising.sort((a, b) => (weights.relevance * b.relevance + weights.originality * b.originality) - (weights.relevance * a.relevance + weights.originality * a.originality));

  const posts = await store.loadPosts();
  const queued: PostCandidate[] = [];
  for (const choice of promising.slice(0, DRAFTS_PER_RUN)) {
    const previous = [...recentPostTexts(posts), ...queued.map((post) => post.draft)];
    const draft = await draftPost(deps.llm, choice.item, choice.angle, previous, deps.context);
    if (draft.post === null) {
      await log.record("post-skipped", subject(choice.item), "model declined to draft", draft.quality, { topic: choice.topic, why: draft.reason });
      continue;
    }
    const text = normalizePostText(draft.post);
    const invalid = validatePostText(text);
    if (invalid) {
      await log.record("post-skipped", subject(choice.item), invalid, draft.quality, { topic: choice.topic });
      continue;
    }
    const verdict = scorePost({ relevance: choice.relevance, originality: choice.originality, quality: draft.quality, duplication: duplicationScore(text, previous) }, rules);
    if (!verdict.accept) {
      await log.record("post-skipped", subject(choice.item), verdict.reason, verdict.score, { topic: choice.topic });
      continue;
    }
    const candidate: PostCandidate = {
      id: randomBytes(4).toString("hex"),
      createdAt: now.toISOString(),
      status: "queued",
      draft: text,
      topic: choice.topic,
      angle: choice.angle,
      basedOn: [choice.item.tweet.url],
      source: choice.item.source,
      scores: verdict.scores,
      reason: draft.reason
    };
    queued.push(candidate);
    await log.record("post-queued", `post/${candidate.id}`, choice.topic, verdict.score, { basedOn: candidate.basedOn });
  }
  if (queued.length > 0) await store.savePosts([...posts, ...queued]);
  return queued;
}
