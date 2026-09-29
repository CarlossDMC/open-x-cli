import type { AgentConfig } from "@open-x/daemon";
import type { Tweet } from "@open-x/shared";
import type { DecisionLog } from "../log.js";
import type { ContentItem, SourceName, XGateway } from "../types.js";

/** X rejects very long queries; terms and handles are split into OR-groups of this size. */
const TERMS_PER_QUERY = 5;
const HANDLES_PER_QUERY = 8;
const TREND_MIN_LIKES = 200;
const SEARCH_COUNT = 20;
const TIMELINE_COUNT = 30;
const MENTIONS_COUNT = 40;
const CONVERSATION_AUTHORS = 8;

export interface CollectOptions {
  sources: SourceName[];
  agent: AgentConfig;
  ownHandle: string;
  knownAuthors: string[];
  now: Date;
}

function chunk<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const quote = (term: string): string => (/\s/.test(term) ? `"${term}"` : term);
const handle = (value: string): string => value.replace(/^@/, "");

/** Search queries per source; exported so they can be inspected and tested. */
export function buildQueries(source: SourceName, options: CollectOptions): Array<{ query: string; sort: "top" | "latest" }> {
  const since = day(new Date(options.now.getTime() - 24 * 3_600_000));
  const groups = chunk(options.agent.searchTerms, TERMS_PER_QUERY);
  switch (source) {
    case "trends":
      return groups.map((group) => ({ query: `lang:en min_faves:${TREND_MIN_LIKES} -filter:replies since:${since} (${group.map(quote).join(" OR ")})`, sort: "top" }));
    case "topics": {
      // One group per run, rotating by hour, so replies see fresh conversations without a search per term.
      const group = groups[options.now.getUTCHours() % groups.length] ?? [];
      return [{ query: `min_faves:${options.agent.replies.minLikes} -filter:replies since:${since} (${group.map(quote).join(" OR ")})`, sort: "latest" }];
    }
    case "watchlist":
      return chunk(options.agent.watchlist.map(handle), HANDLES_PER_QUERY).map((group) => ({ query: `(${group.map((name) => `from:${name}`).join(" OR ")}) -filter:replies since:${since}`, sort: "latest" }));
    case "conversations":
      return chunk(options.knownAuthors.slice(0, CONVERSATION_AUTHORS).map(handle), HANDLES_PER_QUERY).map((group) => ({ query: `(${group.map((name) => `from:${name}`).join(" OR ")}) since:${since}`, sort: "latest" }));
    default:
      return [];
  }
}

async function fetchSource(x: XGateway, source: SourceName, options: CollectOptions): Promise<Tweet[]> {
  if (source === "timeline") return x.timeline(TIMELINE_COUNT);
  if (source === "mentions") {
    const notifications = await x.notifications(MENTIONS_COUNT, true);
    return notifications.flatMap((notification) => (notification.tweet && ["mention", "reply", "quote"].includes(notification.type) ? [notification.tweet] : []));
  }
  const tweets: Tweet[] = [];
  for (const { query, sort } of buildQueries(source, options)) tweets.push(...await x.search(query, SEARCH_COUNT, sort));
  return tweets;
}

/**
 * Reads every requested source once through the daemon. A failing source is logged and skipped; the account's own
 * posts are dropped and each post keeps the first source that returned it (sources are read in priority order).
 */
export async function collect(x: XGateway, options: CollectOptions, log: DecisionLog): Promise<ContentItem[]> {
  const own = handle(options.ownHandle).toLowerCase();
  const items = new Map<string, ContentItem>();
  for (const source of options.sources) {
    let tweets: Tweet[];
    try {
      tweets = await fetchSource(x, source, options);
    } catch (error) {
      await log.record("collector-failed", source, error instanceof Error ? error.message.slice(0, 200) : String(error));
      continue;
    }
    for (const tweet of tweets) {
      if (own && tweet.author.handle.toLowerCase() === own) continue;
      if (!items.has(tweet.id)) items.set(tweet.id, { tweet, source, collectedAt: options.now.toISOString() });
    }
  }
  return [...items.values()];
}
