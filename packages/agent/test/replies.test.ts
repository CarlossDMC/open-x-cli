import { describe, expect, it } from "vitest";
import { regenerateSuggestions, sendReply, skipOpportunity } from "../src/replies/actions.js";
import { renderOpportunity } from "../src/replies/format.js";
import { runReplyPipeline } from "../src/replies/pipeline.js";
import { runCycle } from "../src/run.js";
import { FakeLlm, FakeX, item, NOW, setup, tweet } from "./helpers.js";

const candidates = [
  item(tweet("20", "fan", "We just launched v2!"), "timeline"),
  item(tweet("21", "dba", "Is Postgres good enough as a job queue?"), "topics"),
  item(tweet("22", "old", "ERP agents", { created_at: new Date(NOW.getTime() - 30 * 3_600_000).toISOString() }), "topics"),
  item(tweet("23", "tiny", "agents", { metrics: { likes: 1, reposts: 0, replies: 0, views: 0 } }), "topics"),
  item(tweet("24", "friend", "shipping my SaaS alone"), "mentions"),
  item(tweet("25", "news", "eleição"), "trends")
];

const classifyReplies = () => ({ items: [
  { id: "20", relevance: 0.6, value: 0.1, valueKind: "none", conversation: 0.3, reason: "só daria para elogiar" },
  { id: "25", relevance: 0.1, value: 0, valueKind: "none", conversation: 0.2, reason: "política" },
  { id: "21", relevance: 0.95, value: 0.9, valueKind: "technical", conversation: 0.8, reason: "detalhe técnico sobre fila em Postgres" },
  { id: "24", relevance: 0.8, value: 0.8, valueKind: "question", conversation: 0.9, reason: "pergunta sobre o SaaS dele" }
] });

describe("reply pipeline", () => {
  it("asks whether there is value to add, queues suggestions and never publishes", async () => {
    const { store, log, lines, config, context } = await setup();
    const fake = new FakeLlm({
      classifyReplies,
      suggest: (prompt) => ({ replies: prompt.includes("@dba") ? ["totally agree", "FOR UPDATE SKIP LOCKED makes Postgres a fine queue until a few thousand jobs per second", "SKIP LOCKED plus a partial index on pending rows goes a long way"] : ["great post"] })
    });
    const x = new FakeX();
    const { accepted, authors } = await runReplyPipeline({ llm: fake, store, log, agent: config.agent, context, now: NOW }, candidates, {});
    expect(accepted.map((entry) => entry.postId)).toEqual(["21"]);
    expect(accepted[0]?.suggestedReplies).toHaveLength(2);
    expect(accepted[0]).toMatchObject({ author: "dba", status: "pending", valueKind: "technical" });
    expect(accepted[0]?.finalScore).toBeCloseTo(0.35 * 0.95 + 0.3 * 0.9 + 0.2 * 0.8 + 0.15 * 0.5 ** (1 / 6));
    const log_ = lines.join("\n");
    expect(log_).toMatch(/reply candidate skipped: .*no value to add \[@fan\/20\]/);
    expect(log_).toMatch(/reply candidate skipped: .*relevance too low \[@news\/25\]/);
    expect(log_).toMatch(/reply candidate accepted: score 0\.9\d, detalhe técnico sobre fila em Postgres \[@dba\/21\]/);
    expect(log_).toMatch(/reply candidate skipped: .*only generic replies \[@friend\/24\]/);
    expect(x.replied).toEqual([]);
    expect(authors.friend).toMatchObject({ interactionCount: 1 });
    expect(Object.keys(authors).sort()).toEqual(["dba", "fan", "friend", "news", "old", "tiny"]);
  });

  it("requires explicit send and records the interaction; skip and regenerate work on pending entries", async () => {
    const { store, log, config, context } = await setup();
    const fake = new FakeLlm({ classifyReplies, suggest: () => ({ replies: ["SKIP LOCKED makes Postgres a decent queue for most apps", "what volume are you expecting per second?"] }) });
    await runReplyPipeline({ llm: fake, store, log, agent: config.agent, context, now: NOW }, candidates, {});
    const x = new FakeX();
    expect(renderOpportunity((await store.loadReplies())[0]!)).toContain("x replies send 21 --suggestion 1");
    const sent = await sendReply({ x, store, log, now: NOW }, "21", { suggestion: 2 });
    expect(x.replied).toEqual([{ tweetId: "21", text: "what volume are you expecting per second?" }]);
    expect(sent).toMatchObject({ status: "sent", sentUrl: "https://x.com/carloos_dev/status/r1" });
    expect((await store.loadAuthors()).dba).toMatchObject({ interactionCount: 1, lastReplyAt: NOW.toISOString() });
    await expect(sendReply({ x, store, log, now: NOW }, "21", {})).rejects.toThrow("already sent");
    await expect(regenerateSuggestions({ llm: fake, store, context }, "21")).rejects.toThrow("already sent");
    await expect(sendReply({ x, store, log, now: NOW }, "999", {})).rejects.toThrow("No reply opportunity");
    await store.saveReplies([...(await store.loadReplies()), { ...sent, postId: "30", status: "pending" }]);
    expect((await regenerateSuggestions({ llm: fake, store, context }, "30")).suggestedReplies).toHaveLength(2);
    expect((await skipOpportunity({ store, log, now: NOW }, "30")).status).toBe("skipped");
  });
});

describe("agent cycle", () => {
  it("collects once, feeds both flows and notifies about queued posts and reply opportunities", async () => {
    const { store, log, config } = await setup((c) => { c.agent.handle = "carloos_dev"; });
    const x = new FakeX({ timeline: [tweet("12", "dhh", "agents writing code need adversarial review"), tweet("21", "dba", "Is Postgres good enough as a job queue?")] });
    const fake = new FakeLlm({
      classifyPosts: () => ({ items: [{ id: "12", relevance: 0.9, topic: "review", angle: "revisão vira teste", originality: 0.8 }, { id: "21", relevance: 0.2, topic: "q", angle: "", originality: 0 }] }),
      draft: () => ({ post: "revisar código de agente linha por linha não escala", quality: 0.8, reason: "ok" }),
      classifyReplies: () => ({ items: [{ id: "21", relevance: 0.95, value: 0.9, valueKind: "technical", conversation: 0.8, reason: "fila em Postgres" }, { id: "12", relevance: 0.9, value: 0.2, valueKind: "none", conversation: 0.5, reason: "nada" }] }),
      suggest: () => ({ replies: ["SKIP LOCKED makes Postgres a decent queue for most apps"] })
    });
    const embeds: string[] = [];
    const summary = await runCycle({ x, llm: fake, store, log, config, now: NOW, notify: async (embed) => { embeds.push(embed.title); } }, { flows: ["posts", "replies"], dryRun: true, personality: "" });
    expect(summary.collected).toBe(2);
    expect(summary.queuedPosts).toHaveLength(1);
    expect(summary.publish).toMatchObject({ status: "dry-run" });
    expect(summary.replyOpportunities.map((entry) => entry.postId)).toEqual(["21"]);
    expect(x.posted).toEqual([]);
    expect(x.replied).toEqual([]);
    expect(embeds).toEqual([expect.stringMatching(/^post na fila editorial/), expect.stringMatching(/^post seria publicado \(dry-run\)/), expect.stringMatching(/^Reply opportunity — \d+\/100 · @dba/)]);
    // Watchlist and conversations are empty, so only trends (2 queries) and topics (1) hit search.
    expect(x.searches).toHaveLength(3);
  });
});
