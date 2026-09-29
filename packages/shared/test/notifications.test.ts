import { describe, expect, it } from "vitest";
import { normalizeNotifications } from "../src/normalizers.js";

// Synthetic data in the shape of a real NotificationsTimeline response (viewer_v2 → notification_timeline).
function user(handle: string, name: string): unknown {
  return { user_results: { result: { __typename: "User", rest_id: `u-${handle}`, core: { screen_name: handle, name } } } };
}

function tweet(id: string, handle: string, text: string, legacy: Record<string, unknown> = {}): unknown {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: { user_results: { result: { __typename: "User", core: { screen_name: handle, name: handle.toUpperCase() } } } },
    legacy: { full_text: text, created_at: "Mon Sep 28 20:00:00 +0000 2026", favorite_count: 1, retweet_count: 0, reply_count: 0, ...legacy }
  };
}

function aggregate(id: string, icon: string, actor: string, target?: unknown, timestamp: unknown = "2026-09-23T19:33:12.753Z"): unknown {
  return {
    entryId: `notification-${id}`,
    sortIndex: "1",
    content: {
      __typename: "TimelineTimelineItem",
      entryType: "TimelineTimelineItem",
      itemContent: {
        __typename: "TimelineNotification",
        id,
        itemType: "TimelineNotification",
        notification_icon: icon,
        rich_message: { text: "…", entities: [] },
        template: {
          __typename: "TimelineNotificationAggregateUserActions",
          from_users: [{ __typename: "TimelineNotificationUserRef", ...(user(actor, `${actor} name`) as object) }],
          target_objects: target ? [{ __typename: "TimelineNotificationTweetRef", tweet_results: { result: target } }] : []
        },
        timestamp_ms: timestamp
      }
    }
  };
}

function tweetEntry(result: unknown): unknown {
  const id = (result as { rest_id?: string; tweet?: { rest_id: string } }).rest_id ?? (result as { tweet: { rest_id: string } }).tweet.rest_id;
  return {
    entryId: `notification-${id}`,
    sortIndex: "1",
    content: { __typename: "TimelineTimelineItem", itemContent: { __typename: "TimelineTweet", itemType: "TimelineTweet", tweet_results: { result } } }
  };
}

function payload(entries: unknown[]): unknown {
  return { data: { viewer_v2: { user_results: { result: { notification_timeline: { timeline: { instructions: [
    { type: "TimelineClearCache" },
    { type: "TimelineAddEntries", entries: [...entries, { entryId: "cursor-top-1", content: { __typename: "TimelineTimelineCursor" } }] }
  ] } } } } } } };
}

describe("notification normalizer", () => {
  const myPost = tweet("100", "carloos_dev", "meu post");
  const result = normalizeNotifications(payload([
    tweetEntry(tweet("201", "alice", "@carloos_dev concordo", { in_reply_to_status_id_str: "100" })),
    aggregate("n-like", "heart_icon", "bob", myPost),
    tweetEntry(tweet("202", "carol", "olha isso @carloos_dev")),
    aggregate("n-rec", "recommendation_icon", "someone", tweet("300", "someone", "post recomendado")),
    tweetEntry({ __typename: "TweetWithVisibilityResults", tweet: tweet("203", "dave", "quote", { is_quote_status: true }) }),
    aggregate("n-follow", "person_icon", "erin", undefined, "1790000000000"),
    aggregate("n-repost", "retweet_icon", "frank", myPost),
    aggregate("n-alert", "security_alert_icon", "x")
  ]));

  it("keeps user actions in timeline order and drops recommendations and alerts", () => {
    expect(result.map((item) => [item.type, item.actor.handle])).toEqual([
      ["reply", "alice"],
      ["like", "bob"],
      ["mention", "carol"],
      ["quote", "dave"],
      ["follow", "erin"],
      ["repost", "frank"]
    ]);
  });

  it("attaches the tweet, a stable id and a timestamp", () => {
    expect(result[0]).toMatchObject({ id: "201", tweet: { id: "201", in_reply_to: "100", url: "https://x.com/alice/status/201" } });
    expect(result[1]).toMatchObject({ id: "n-like", actor: { handle: "bob", name: "bob name" }, tweet: { id: "100", text: "meu post" }, created_at: "2026-09-23T19:33:12.753Z" });
    expect(result[4]).toMatchObject({ created_at: new Date(1790000000000).toISOString() });
    expect(result[4]).not.toHaveProperty("tweet");
  });

  it("returns nothing for payloads without notification entries", () => {
    expect(normalizeNotifications(payload([]))).toEqual([]);
    expect(normalizeNotifications({ notification_type: "mention", id: "1", actor: { screen_name: "legacy" } })).toEqual([]);
  });
});
