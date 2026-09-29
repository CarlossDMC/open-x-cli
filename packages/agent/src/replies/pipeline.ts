import type { Llm } from "../llm.js";
import type { DecisionLog } from "../log.js";
import type { PipelineDeps } from "../posts/pipeline.js";
import { getAuthor, observeAuthors, type Authors } from "../relationships/authors.js";
import type { Classification } from "../scoring/classify.js";
import { freshnessScore, scoreReply } from "../scoring/scores.js";
import type { ContentItem, ReplyOpportunity, SourceName } from "../types.js";
import { suggestReplies } from "./suggest.js";

/** Read order doubles as priority: people who talk to the account first, strangers last. */
export const REPLY_SOURCES: SourceName[] = ["mentions", "conversations", "watchlist", "topics", "trends", "timeline"];
/** Mentions and ongoing conversations qualify regardless of like counts. */
const ALWAYS_ELIGIBLE: SourceName[] = ["mentions", "conversations"];

const subject = (item: ContentItem): string => `@${item.tweet.author.handle}/${item.tweet.id}`;

export function replyEligible(items: ContentItem[], known: Set<string>, deps: Pick<PipelineDeps, "agent" | "now">): ContentItem[] {
  const { replies } = deps.agent;
  const maxAge = replies.maxAgeHours * 3_600_000;
  const priority = (item: ContentItem): number => REPLY_SOURCES.indexOf(item.source);
  return items
    .filter((item) => REPLY_SOURCES.includes(item.source) && !known.has(item.tweet.id))
    .filter((item) => {
      const created = Date.parse(item.tweet.created_at);
      return Number.isFinite(created) && deps.now.getTime() - created <= maxAge;
    })
    .filter((item) => ALWAYS_ELIGIBLE.includes(item.source) || item.tweet.metrics.likes >= replies.minLikes)
    .sort((a, b) => priority(a) - priority(b) || b.tweet.metrics.likes - a.tweet.metrics.likes)
    .slice(0, replies.maxItemsPerRun);
}

export interface ReplyPipelineDeps extends PipelineDeps {
  llm: Llm;
  log: DecisionLog;
}

/** Collected posts the reply flow has not evaluated and that are not already in the queue. */
export async function selectReplyItems(deps: Pick<PipelineDeps, "store" | "agent" | "now">, collected: ContentItem[]): Promise<ContentItem[]> {
  const [seen, queue] = await Promise.all([deps.store.loadSeen(), deps.store.loadReplies()]);
  return replyEligible(collected, new Set([...seen.replies, ...queue.map((entry) => entry.postId)]), deps);
}

/**
 * candidate → relevance, value, conversation (model) + freshness, relationship (code) → weighted score → suggestions
 * → approval queue. `items` come from selectReplyItems and `classified` from classifyItems. Nothing is published here;
 * `x replies send` is the only way a reply leaves the queue.
 */
export async function runReplyPipeline(
  deps: ReplyPipelineDeps, items: ContentItem[], classified: Map<string, Classification>, collected: ContentItem[], authorsIn: Authors
): Promise<{ accepted: ReplyOpportunity[]; authors: Authors }> {
  const { store, log, agent, now } = deps;
  const rules = agent.scoring.reply;
  const authors = observeAuthors(authorsIn, collected, now);
  if (items.length === 0) return { accepted: [], authors };
  const [seen, queue] = await Promise.all([store.loadSeen(), store.loadReplies()]);
  await store.saveSeen({ ...seen, replies: [...seen.replies, ...items.map((item) => item.tweet.id)] });

  const ranked: Array<{ item: ContentItem; entry: Classification; verdict: ReturnType<typeof scoreReply> }> = [];
  for (const item of items) {
    const entry = classified.get(item.tweet.id);
    if (!entry) continue;
    const relationship = getAuthor(authors, item.tweet.author.handle)?.relationshipScore ?? 0;
    const verdict = scoreReply({
      relevance: entry.relevance,
      value: entry.valueKind === "none" ? 0 : entry.value,
      conversation: entry.conversation,
      freshness: freshnessScore(item.tweet.created_at, now, rules.freshnessHalfLifeHours),
      relationship
    }, rules);
    if (!verdict.accept) {
      // Irrelevant posts are reported as such even when the model also found no value in them.
      const reason = verdict.reason !== "relevance too low" && entry.valueKind === "none" ? "no value to add" : verdict.reason;
      await log.record("reply-skipped", subject(item), reason, verdict.score);
      continue;
    }
    ranked.push({ item, entry, verdict });
  }
  ranked.sort((a, b) => b.verdict.score - a.verdict.score);

  const accepted: ReplyOpportunity[] = [];
  for (const { item, entry, verdict } of ranked) {
    if (accepted.length >= agent.replies.maxOpportunitiesPerRun) {
      await log.record("reply-skipped", subject(item), "run limit reached", verdict.score);
      continue;
    }
    if (entry.valueKind === "none") continue;
    const suggestions = await suggestReplies(deps.llm, { author: item.tweet.author.handle, text: item.tweet.text, valueKind: entry.valueKind, reason: entry.reason }, deps.context);
    if (suggestions.length === 0) {
      await log.record("reply-skipped", subject(item), "only generic replies", verdict.score);
      continue;
    }
    const opportunity: ReplyOpportunity = {
      postId: item.tweet.id,
      author: item.tweet.author.handle,
      authorName: item.tweet.author.name,
      text: item.tweet.text,
      url: item.tweet.url,
      createdAt: item.tweet.created_at,
      source: item.source,
      relevanceScore: verdict.scores.relevance,
      valueScore: verdict.scores.value,
      conversationScore: verdict.scores.conversation,
      freshnessScore: verdict.scores.freshness,
      relationshipScore: verdict.scores.relationship,
      finalScore: verdict.score,
      valueKind: entry.valueKind,
      reason: entry.reason,
      suggestedReplies: suggestions,
      status: "pending",
      foundAt: now.toISOString()
    };
    accepted.push(opportunity);
    await log.record("reply-accepted", subject(item), entry.reason, verdict.score);
  }
  if (accepted.length > 0) await store.saveReplies([...queue, ...accepted]);
  return { accepted, authors };
}
