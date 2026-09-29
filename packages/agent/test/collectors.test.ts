import { describe, expect, it } from "vitest";
import { buildQueries, collect } from "../src/collectors/index.js";
import type { Notification } from "@open-x/shared";
import { FakeX, NOW, setup, tweet } from "./helpers.js";

describe("collectors", () => {
  it("builds bounded search queries per source", async () => {
    const { config } = await setup((c) => { c.agent.watchlist = ["dhh", "@levelsio"]; });
    const options = { sources: [], agent: config.agent, ownHandle: "", knownAuthors: ["alice"], now: NOW };
    const trends = buildQueries("trends", options);
    expect(trends).toHaveLength(2);
    expect(trends[0]?.query).toBe('lang:en min_faves:200 -filter:replies since:2026-09-28 ("AI agents" OR LLM OR SaaS OR startup OR database)');
    expect(buildQueries("watchlist", options)).toEqual([{ query: "(from:dhh OR from:levelsio) -filter:replies since:2026-09-28", sort: "latest" }]);
    expect(buildQueries("conversations", options)[0]?.query).toBe("(from:alice) since:2026-09-28");
    expect(buildQueries("topics", options)).toHaveLength(1);
    expect(buildQueries("watchlist", { ...options, agent: { ...config.agent, watchlist: [] } })).toEqual([]);
  });

  it("dedupes, drops the account's own posts, keeps source priority and survives a failing source", async () => {
    const { config, log, lines } = await setup();
    const shared = tweet("1", "alice", "agents + postgres");
    const mention: Notification = { id: "1", type: "mention", actor: { handle: "alice", name: "A" }, tweet: shared, created_at: shared.created_at };
    const x = new FakeX({ notifications: [mention], timeline: [shared, tweet("2", "carloos_dev", "meu post"), tweet("3", "bob", "outro")], failSearch: true });
    const items = await collect(x, { sources: ["mentions", "trends", "timeline"], agent: config.agent, ownHandle: "@Carloos_Dev", knownAuthors: [], now: NOW }, log);
    expect(items.map((entry) => [entry.tweet.id, entry.source])).toEqual([["1", "mentions"], ["3", "timeline"]]);
    expect(lines.some((line) => line.includes("collector failed: TIMEOUT: search [trends]"))).toBe(true);
  });
});
