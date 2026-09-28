import { describe, expect, it } from "vitest";
import { normalizeCreateTweet, normalizeTimeline } from "../src/index.js";

const tweet = {
  result: {
    rest_id: "100",
    core: { user_results: { result: { legacy: { screen_name: "alice", name: "Alice" } } } },
    legacy: { full_text: "hello", created_at: "now", favorite_count: 2, retweet_count: 1, reply_count: 3 },
    views: { count: "10" }
  }
};

describe("X response normalizers", () => {
  it("extracts and deduplicates timeline tweets", () => {
    expect(normalizeTimeline({ entries: [tweet, tweet] })).toEqual([expect.objectContaining({ id: "100", text: "hello" })]);
  });

  it("extracts the server-confirmed tweet ID", () => {
    expect(normalizeCreateTweet({ data: tweet })).toEqual({ id: "100" });
    expect(normalizeCreateTweet({ errors: [{ message: "Duplicate" }] })).toEqual({ error: "Duplicate" });
  });

  it("supports current core user and note tweet fields", () => {
    const current = {
      rest_id: "101",
      core: { user_results: { result: { core: { screen_name: "bob", name: "Bob" } } } },
      legacy: { created_at: "now" },
      note_tweet: { note_tweet_results: { result: { text: "a long post" } } }
    };
    expect(normalizeTimeline({ data: current })).toEqual([
      expect.objectContaining({ id: "101", text: "a long post", author: { handle: "bob", name: "Bob" } })
    ]);
  });
});
