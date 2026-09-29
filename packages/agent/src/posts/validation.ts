import { maxSimilarity } from "../scoring/scores.js";

export const MAX_WEIGHTED_LENGTH = 280;

const BANNED = [/🚀/u, /(^|\s)#\p{L}/u, /game.?changer/i, /revolution/i, /the future is here/i, /\b10x\b/i, /thread\s*🧵/u, /👇/u, /grateful to announce|thrilled to share/i];

/** X's weighted length: URLs count 23, characters outside Latin and other basic ranges (emoji, CJK) count 2. */
export function weightedLength(text: string): number {
  const urls = text.match(/https?:\/\/\S+/g) ?? [];
  let length = urls.length * 23;
  for (const char of text.replace(/https?:\/\/\S+/g, "")) length += (char.codePointAt(0) ?? 0) > 0x10ff ? 2 : 1;
  return length;
}

/** Posts are a single paragraph: line breaks and repeated spaces collapse into one space. */
export function normalizePostText(text: string): string {
  return text.replace(/\s*\n+\s*/g, " ").replace(/[ \t]{2,}/g, " ").trim();
}

/** Hedging filler that must not close a post; the account takes a position instead. */
const HEDGED_ENDING = /[,.;\s](sla|sei lá|não sei|vamos ver|enfim)[.!…]*$/i;

/** Rules every draft must pass; returns the first failure or null. */
export function validatePostText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "empty post";
  if (weightedLength(trimmed) > MAX_WEIGHTED_LENGTH) return `too long (${weightedLength(trimmed)} > ${MAX_WEIGHTED_LENGTH})`;
  const banned = BANNED.find((pattern) => pattern.test(trimmed));
  if (banned) return `contains a banned pattern: ${banned}`;
  if (/@\w/.test(trimmed)) return "mentions another account";
  if (HEDGED_ENDING.test(trimmed)) return "ends hedging";
  return null;
}

export function duplicationScore(text: string, previous: string[]): number {
  return maxSimilarity(text, previous);
}

const GENERIC = /^(great|nice|awesome|amazing|love|totally|so true|this|agreed?|100%|exactly|well said|good (post|point)|concordo|isso|perfeito|excelente|muito bom|top|verdade|sensacional)\b[\s\S]{0,40}$/i;

/** Replies that only praise or agree carry no value and are discarded. */
export function validateReplyText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "empty reply";
  if (weightedLength(trimmed) > MAX_WEIGHTED_LENGTH) return "too long";
  if (GENERIC.test(trimmed) || trimmed.split(/\s+/).length < 4) return "generic reply";
  const banned = BANNED.find((pattern) => pattern.test(trimmed));
  if (banned) return `contains a banned pattern: ${banned}`;
  return null;
}
