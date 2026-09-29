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

/** X's notification icons for aggregated actions; other icons (recommendations, security, milestones) are not user actions. */
const NOTIFICATION_ICON_TYPES: Record<string, Notification["type"]> = {
  heart_icon: "like",
  person_icon: "follow",
  retweet_icon: "repost"
};

/** timestamp_ms is an ISO date in current responses despite its name; epoch milliseconds are accepted too. */
function notificationTime(value: unknown): string {
  const raw = typeof value === "number" ? value : string(value);
  if (raw === undefined) return "";
  const time = typeof raw === "number" || /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : "";
}

function tweetResult(container: JsonObject | undefined): JsonObject | undefined {
  const result = object(object(container?.tweet_results)?.result);
  // Tweets with visibility restrictions wrap the real tweet one level deeper.
  return string(result?.__typename) === "TweetWithVisibilityResults" ? object(result?.tweet) : result;
}

function userHandle(user: JsonObject | undefined): { handle: string; name: string } | undefined {
  const core = object(user?.core);
  const legacy = object(user?.legacy);
  const handle = string(core?.screen_name) ?? string(legacy?.screen_name);
  if (!handle) return undefined;
  return { handle, name: string(core?.name) ?? string(legacy?.name) ?? handle };
}

/**
 * Reads NotificationsTimeline payloads. Likes, follows and reposts arrive as TimelineNotification items identified by
 * notification_icon; mentions, replies and quotes arrive as TimelineTweet items. Entries keep the timeline's order, newest first.
 */
export function normalizeNotifications(payload: unknown): Notification[] {
  const notifications = new Map<string, Notification>();
  for (const entry of allObjects(payload)) {
    if (!string(entry.entryId)?.startsWith("notification-")) continue;
    const item = object(object(entry.content)?.itemContent);
    if (!item) continue;
    if (string(item.__typename) === "TimelineNotification") {
      const type = NOTIFICATION_ICON_TYPES[string(item.notification_icon) ?? ""];
      const id = string(item.id);
      const template = object(item.template);
      const fromUsers = Array.isArray(template?.from_users) ? template.from_users : [];
      const actor = userHandle(object(object(object(fromUsers[0])?.user_results)?.result));
      if (!type || !id || !actor) continue;
      const targets = Array.isArray(template?.target_objects) ? template.target_objects : [];
      const target = tweetResult(object(targets[0]));
      const tweet = target ? normalizeTweetCandidate({ result: target }) : undefined;
      notifications.set(id, { id, type, actor, ...(tweet === undefined ? {} : { tweet }), created_at: notificationTime(item.timestamp_ms) });
      continue;
    }
    if (string(item.itemType) === "TimelineTweet" || string(item.__typename) === "TimelineTweet") {
      const raw = tweetResult(item);
      const tweet = raw ? normalizeTweetCandidate({ result: raw }) : undefined;
      if (!tweet) continue;
      const legacy = object(raw?.legacy);
      const type: Notification["type"] = tweet.in_reply_to ? "reply" : legacy?.is_quote_status === true ? "quote" : "mention";
      notifications.set(tweet.id, { id: tweet.id, type, actor: tweet.author, tweet, created_at: tweet.created_at });
    }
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
