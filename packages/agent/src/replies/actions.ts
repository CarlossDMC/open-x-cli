import type { Llm } from "../llm.js";
import type { DecisionLog } from "../log.js";
import type { PromptContext } from "../prompt.js";
import { weightedLength, MAX_WEIGHTED_LENGTH } from "../posts/validation.js";
import { recordReply } from "../relationships/authors.js";
import type { AgentStore } from "../store.js";
import type { ReplyOpportunity, XGateway } from "../types.js";
import { suggestReplies } from "./suggest.js";

export async function listOpportunities(store: AgentStore, includeDecided = false): Promise<ReplyOpportunity[]> {
  const queue = await store.loadReplies();
  return queue.filter((entry) => includeDecided || entry.status === "pending").sort((a, b) => b.finalScore - a.finalScore);
}

async function find(store: AgentStore, postId: string): Promise<{ queue: ReplyOpportunity[]; entry: ReplyOpportunity }> {
  const queue = await store.loadReplies();
  const entry = queue.find((item) => item.postId === postId);
  if (!entry) throw new Error(`No reply opportunity for post ${postId}`);
  return { queue, entry };
}

export interface SendChoice {
  /** 1-based index into suggestedReplies. */
  suggestion?: number;
  /** Edited or custom text; takes precedence over suggestion. */
  text?: string;
}

export function chooseReplyText(entry: ReplyOpportunity, choice: SendChoice): string {
  const text = (choice.text ?? entry.suggestedReplies[(choice.suggestion ?? 1) - 1] ?? "").trim();
  if (!text) throw new Error(choice.text === undefined ? `Suggestion ${choice.suggestion ?? 1} does not exist` : "Reply text is empty");
  if (weightedLength(text) > MAX_WEIGHTED_LENGTH) throw new Error(`Reply is too long (${weightedLength(text)} > ${MAX_WEIGHTED_LENGTH})`);
  return text;
}

/** The only path that publishes a reply: an explicit call from `x replies send`. */
export async function sendReply(deps: { x: XGateway; store: AgentStore; log: DecisionLog; now: Date }, postId: string, choice: SendChoice): Promise<ReplyOpportunity> {
  const { queue, entry } = await find(deps.store, postId);
  if (entry.status !== "pending") throw new Error(`Reply opportunity ${postId} is already ${entry.status}`);
  const text = chooseReplyText(entry, choice);
  const tweet = await deps.x.reply(postId, text);
  entry.status = "sent";
  entry.sentText = text;
  entry.sentUrl = tweet.url;
  entry.decidedAt = deps.now.toISOString();
  await deps.store.saveReplies(queue);
  await deps.store.saveAuthors(recordReply(await deps.store.loadAuthors(), entry.author, entry.authorName, deps.now));
  await deps.log.record("reply-sent", `@${entry.author}/${postId}`, tweet.url, entry.finalScore);
  return entry;
}

export async function skipOpportunity(deps: { store: AgentStore; log: DecisionLog; now: Date }, postId: string): Promise<ReplyOpportunity> {
  const { queue, entry } = await find(deps.store, postId);
  entry.status = "skipped";
  entry.decidedAt = deps.now.toISOString();
  await deps.store.saveReplies(queue);
  await deps.log.record("reply-dismissed", `@${entry.author}/${postId}`, "skipped manually", entry.finalScore);
  return entry;
}

export async function regenerateSuggestions(deps: { llm: Llm; store: AgentStore; context: PromptContext }, postId: string): Promise<ReplyOpportunity> {
  const { queue, entry } = await find(deps.store, postId);
  if (entry.status !== "pending") throw new Error(`Reply opportunity ${postId} is already ${entry.status}`);
  const suggestions = await suggestReplies(deps.llm, { author: entry.author, text: entry.text, valueKind: entry.valueKind, reason: entry.reason }, deps.context);
  if (suggestions.length === 0) throw new Error("The model found nothing useful to add this time; the previous suggestions were kept");
  entry.suggestedReplies = suggestions;
  await deps.store.saveReplies(queue);
  return entry;
}
