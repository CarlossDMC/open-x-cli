import type { ScoringConfig } from "@open-x/daemon";

export const clamp = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

/** 1 for a post published now, halving every halfLifeHours. */
export function freshnessScore(createdAt: string, now: Date, halfLifeHours: number): number {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return 0;
  const ageHours = Math.max(0, now.getTime() - created) / 3_600_000;
  return clamp(0.5 ** (ageHours / halfLifeHours));
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").match(/\p{L}{3,}/gu) ?? []);
}

/** Jaccard similarity of words with three or more letters, accent-insensitive. */
export function similarity(left: string, right: string): number {
  const a = words(left);
  const b = words(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export function maxSimilarity(text: string, others: string[]): number {
  return others.reduce((highest, other) => Math.max(highest, similarity(text, other)), 0);
}

export interface PostScoreInput {
  relevance: number;
  originality: number;
  quality: number;
  duplication: number;
}

export type Verdict<T> = { accept: true; score: number; scores: T } | { accept: false; score: number; scores: T; reason: string };

/**
 * Weighted post score minus the duplication penalty. Each gate names the first rule that failed, so a skip
 * reads as "relevance too low" rather than a bare number.
 */
export function scorePost(input: PostScoreInput, config: ScoringConfig["post"]): Verdict<PostScoreInput & { final: number }> {
  const scores = { relevance: clamp(input.relevance), originality: clamp(input.originality), quality: clamp(input.quality), duplication: clamp(input.duplication) };
  const weighted = config.weights.relevance * scores.relevance + config.weights.originality * scores.originality + config.weights.quality * scores.quality;
  const final = clamp(weighted - config.duplicationPenalty * scores.duplication);
  const result = { ...scores, final };
  if (scores.duplication >= config.duplicateSimilarity) return { accept: false, score: final, scores: result, reason: "duplicate of a recent post" };
  if (final < config.minScore) return { accept: false, score: final, scores: result, reason: `score below ${config.minScore}` };
  return { accept: true, score: final, scores: result };
}

export interface ReplyScoreInput {
  relevance: number;
  value: number;
  conversation: number;
  freshness: number;
  relationship: number;
}

export function scoreReply(input: ReplyScoreInput, config: ScoringConfig["reply"]): Verdict<ReplyScoreInput & { final: number }> {
  const scores = {
    relevance: clamp(input.relevance), value: clamp(input.value), conversation: clamp(input.conversation),
    freshness: clamp(input.freshness), relationship: clamp(input.relationship)
  };
  const weights = config.weights;
  const weighted = weights.relevance * scores.relevance + weights.value * scores.value + weights.conversation * scores.conversation + weights.freshness * scores.freshness;
  const final = clamp(weighted + config.relationshipBoost * scores.relationship);
  const result = { ...scores, final };
  if (scores.relevance < config.minRelevance) return { accept: false, score: final, scores: result, reason: "relevance too low" };
  if (scores.value < config.minValue) return { accept: false, score: final, scores: result, reason: "no value to add" };
  if (final < config.minScore) return { accept: false, score: final, scores: result, reason: `score below ${config.minScore}` };
  return { accept: true, score: final, scores: result };
}
