import { clamp } from "../scoring/scores.js";
import type { AuthorMemory, ContentItem } from "../types.js";

/** How the relationship score is built; kept together so the formula is readable and easy to tune. */
export const RELATIONSHIP_SCORING = {
  followedWeight: 0.2,
  interactionWeight: 0.6,
  /** Interactions beyond this count do not raise the score further. */
  interactionSaturation: 5,
  recencyWeight: 0.2,
  recencyHalfLifeDays: 30
} as const;

export type Authors = Record<string, AuthorMemory>;

const key = (handle: string): string => handle.replace(/^@/, "").toLowerCase();

export function relationshipScore(author: AuthorMemory, now: Date): number {
  const rules = RELATIONSHIP_SCORING;
  const followed = author.followedByMe === true ? 1 : 0;
  const interactions = Math.min(author.interactionCount, rules.interactionSaturation) / rules.interactionSaturation;
  const last = author.lastInteractionAt ? Date.parse(author.lastInteractionAt) : Number.NaN;
  const recency = Number.isFinite(last) ? 0.5 ** ((now.getTime() - last) / 86_400_000 / rules.recencyHalfLifeDays) : 0;
  return clamp(rules.followedWeight * followed + rules.interactionWeight * interactions + rules.recencyWeight * recency);
}

function blank(handle: string, name: string, now: Date): AuthorMemory {
  return {
    username: handle, name, topics: [], followedByMe: null, seenCount: 0, interactionCount: 0,
    firstSeenAt: now.toISOString(), lastSeenAt: now.toISOString(), lastInteractionAt: null, lastReplyAt: null, relationshipScore: 0
  };
}

export function getAuthor(authors: Authors, handle: string): AuthorMemory | undefined {
  return authors[key(handle)];
}

/** Records that collectors saw these authors; mentions of the account count as an interaction from them. */
export function observeAuthors(authors: Authors, items: ContentItem[], now: Date): Authors {
  const next = { ...authors };
  for (const item of items) {
    const handle = item.tweet.author.handle;
    const current = next[key(handle)] ?? blank(handle, item.tweet.author.name, now);
    const updated: AuthorMemory = { ...current, name: item.tweet.author.name, seenCount: current.seenCount + 1, lastSeenAt: now.toISOString() };
    if (item.source === "mentions") {
      updated.interactionCount += 1;
      updated.lastInteractionAt = item.tweet.created_at && Number.isFinite(Date.parse(item.tweet.created_at)) ? new Date(item.tweet.created_at).toISOString() : now.toISOString();
    }
    updated.relationshipScore = relationshipScore(updated, now);
    next[key(handle)] = updated;
  }
  return next;
}

/** Called when the account replies to someone. */
export function recordReply(authors: Authors, handle: string, name: string, now: Date): Authors {
  const current = authors[key(handle)] ?? blank(handle, name, now);
  const updated = { ...current, interactionCount: current.interactionCount + 1, lastInteractionAt: now.toISOString(), lastReplyAt: now.toISOString() };
  return { ...authors, [key(handle)]: { ...updated, relationshipScore: relationshipScore(updated, now) } };
}

/** Authors the account already talked to, strongest relationship first. */
export function knownAuthors(authors: Authors, limit: number): string[] {
  return Object.values(authors).filter((author) => author.interactionCount > 0)
    .sort((a, b) => b.relationshipScore - a.relationshipScore).slice(0, limit).map((author) => author.username);
}
