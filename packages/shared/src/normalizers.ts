import type { Notification, Tweet } from "./domain.js";

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function number(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (typeof value === "string") return Math.max(0, Number.parseInt(value, 10) || 0);
  return 0;
}

function allObjects(root: unknown): JsonObject[] {
  const found: JsonObject[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    const record = value as JsonObject;
    found.push(record);
    for (const child of Object.values(record)) visit(child);
  };
  visit(root);
  return found;
}

function normalizeTweetCandidate(candidate: JsonObject): Tweet | undefined {
  const result = object(candidate.result) ?? candidate;
  const legacy = object(result.legacy);
  const core = object(result.core);
  const user = object(object(core?.user_results)?.result);
  const userLegacy = object(user?.legacy);
  const userCore = object(user?.core);
  const noteText = string(object(object(object(result.note_tweet)?.note_tweet_results)?.result)?.text);
  const id = string(result.rest_id) ?? string(legacy?.id_str);
  const text = string(legacy?.full_text) ?? noteText;
  const handle = string(userLegacy?.screen_name) ?? string(userCore?.screen_name);
  if (!id || text === undefined || !handle) return undefined;
  const mediaEntities = Array.isArray(object(legacy?.extended_entities)?.media)
    ? object(legacy?.extended_entities)?.media as unknown[]
    : [];
  const media = mediaEntities.flatMap((entry) => {
    const item = object(entry);
    const rawType = string(item?.type);
    const url = string(item?.media_url_https);
    if (!url || !rawType) return [];
    const type = rawType === "photo" ? "image" : rawType === "animated_gif" ? "gif" : "video";
    const altText = string(item?.ext_alt_text);
    return [{ type, url, ...(altText ? { alt_text: altText } : {}) }] as Tweet["media"];
  });
  return {
    id,
    url: `https://x.com/${handle}/status/${id}`,
    author: { handle, name: string(userLegacy?.name) ?? string(userCore?.name) ?? handle },
    text,
    created_at: string(legacy?.created_at) ?? "",
    media,
    metrics: {
      likes: number(legacy?.favorite_count),
      reposts: number(legacy?.retweet_count),
      replies: number(legacy?.reply_count),
      views: number(object(result.views)?.count)
    },
    ...(string(legacy?.in_reply_to_status_id_str) ? { in_reply_to: string(legacy?.in_reply_to_status_id_str) } : {})
  };
}

export function normalizeTimeline(payload: unknown): Tweet[] {
  const tweets = new Map<string, Tweet>();
  for (const candidate of allObjects(payload)) {
    const entryId = string(candidate.entryId);
    if (entryId?.startsWith("promoted-") || candidate.promotedMetadata !== undefined) continue;
    const tweet = normalizeTweetCandidate(candidate);
    if (tweet !== undefined) tweets.set(tweet.id, tweet);
  }
  return [...tweets.values()];
}

export function normalizeNotifications(payload: unknown): Notification[] {
  const notifications = new Map<string, Notification>();
  for (const candidate of allObjects(payload)) {
    const typeValue = string(candidate.notification_type) ?? string(candidate.type);
    if (!typeValue || !["mention", "reply", "like", "repost", "follow", "quote"].includes(typeValue)) continue;
    const id = string(candidate.id) ?? string(candidate.rest_id);
    const actorObject = object(candidate.actor) ?? object(candidate.user);
    const actorLegacy = object(actorObject?.legacy) ?? actorObject;
    const handle = string(actorLegacy?.screen_name) ?? string(actorLegacy?.handle);
    if (!id || !handle) continue;
    const tweet = allObjects(candidate).map(normalizeTweetCandidate).find((value) => value !== undefined);
    notifications.set(id, {
      id,
      type: typeValue as Notification["type"],
      actor: { handle, name: string(actorLegacy?.name) ?? handle },
      ...(tweet === undefined ? {} : { tweet }),
      created_at: string(candidate.created_at) ?? ""
    });
  }
  return [...notifications.values()];
}

export function normalizeCreateTweet(payload: unknown): { id: string } | { error: string } {
  const errors = object(payload)?.errors;
  if (Array.isArray(errors)) {
    const message = errors.map((entry) => string(object(entry)?.message)).find(Boolean);
    if (message) return { error: message };
  }
  for (const candidate of allObjects(payload)) {
    const id = string(candidate.rest_id);
    if (id && object(candidate.legacy)?.full_text !== undefined) return { id };
  }
  return { error: "CreateTweet response did not contain a tweet ID" };
}
