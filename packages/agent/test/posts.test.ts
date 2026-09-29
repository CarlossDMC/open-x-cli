import { describe, expect, it } from "vitest";
import { runPostPipeline } from "../src/posts/pipeline.js";
import { cadenceBlock, publishCandidate, publishDue, skipCandidate } from "../src/posts/publisher.js";
import type { PostCandidate } from "../src/types.js";
import { FakeLlm, FakeX, item, NOW, setup, tweet } from "./helpers.js";

const items = [
  item(tweet("10", "meme", "lol", { metrics: { likes: 9000, reposts: 0, replies: 0, views: 0 } }), "timeline"),
  item(tweet("11", "news", "Postgres 19 ships async IO"), "trends"),
  item(tweet("12", "dhh", "agents writing code need adversarial review"), "trends")
];

function llm(draft: string | null = "revisar código de agente linha por linha não escala") {
  return new FakeLlm({
    classifyPosts: () => ({ items: [
      { id: "10", relevance: 0.1, topic: "meme", angle: "", originality: 0 },
      { id: "11", relevance: 0.9, topic: "postgres 19", angle: "", originality: 0 },
      { id: "12", relevance: 0.9, topic: "review de código de agente", angle: "revisão vira teste + outro agente", originality: 0.8 }
    ] }),
    draft: () => ({ post: draft, quality: 0.8, reason: "opinião própria" })
  });
}

describe("post pipeline", () => {
  it("skips irrelevant trends and posts without an own angle, and queues the rest", async () => {
    const { store, log, lines, config, context } = await setup();
    const fake = llm();
    const queued = await runPostPipeline({ llm: fake, store, log, agent: config.agent, context, now: NOW }, items);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ status: "queued", topic: "review de código de agente", basedOn: ["https://x.com/dhh/status/12"] });
    expect(queued[0]?.scores.final).toBeCloseTo(0.4 * 0.9 + 0.35 * 0.8 + 0.25 * 0.8);
    expect(lines.join("\n")).toMatch(/trend skipped: score 0\.10, relevance too low \[@meme\/10\]/);
    expect(lines.join("\n")).toMatch(/post skipped: score 0\.00, no original angle \[@news\/11\]/);
    expect(lines.join("\n")).toMatch(/post queued: score 0\.84/);
    expect(fake.calls).toEqual(["classifyPosts", "draft"]);
  });

  it("scores each collected post only once", async () => {
    const { store, log, config, context } = await setup();
    const fake = llm();
    await runPostPipeline({ llm: fake, store, log, agent: config.agent, context, now: NOW }, items);
    const again = await runPostPipeline({ llm: fake, store, log, agent: config.agent, context, now: NOW }, items);
    expect(again).toEqual([]);
    expect(fake.calls).toEqual(["classifyPosts", "draft"]);
  });

  it("returns DO_NOT_POST when the model declines or the draft duplicates a recent post", async () => {
    const declined = await setup();
    expect(await runPostPipeline({ llm: llm(null), store: declined.store, log: declined.log, agent: declined.config.agent, context: declined.context, now: NOW }, items)).toEqual([]);
    expect(declined.lines.join("\n")).toMatch(/post skipped: .*model declined to draft/);

    const dup = await setup();
    await dup.store.savePosts([{ id: "old", createdAt: NOW.toISOString(), status: "published", draft: "revisar código de agente linha por linha não escala", topic: "", angle: "", basedOn: [], source: "trends", scores: { relevance: 1, originality: 1, quality: 1, duplication: 0, final: 1 }, reason: "", decidedAt: NOW.toISOString() }]);
    expect(await runPostPipeline({ llm: llm(), store: dup.store, log: dup.log, agent: dup.config.agent, context: dup.context, now: NOW }, items)).toEqual([]);
    expect(dup.lines.join("\n")).toMatch(/post skipped: .*duplicate of a recent post/);
  });
});

function candidate(id: string, final: number, extra: Partial<PostCandidate> = {}): PostCandidate {
  return { id, createdAt: NOW.toISOString(), status: "queued", draft: `draft ${id} sobre agentes`, topic: "t", angle: "a", basedOn: [], source: "trends", scores: { relevance: 1, originality: 1, quality: 1, duplication: 0, final }, reason: "", ...extra };
}

describe("publisher", () => {
  it("publishes the best queued candidate and then waits for the cadence", async () => {
    const { store, log, config } = await setup();
    await store.savePosts([candidate("a", 0.7), candidate("b", 0.9)]);
    const x = new FakeX();
    const first = await publishDue({ x, store, log, agent: config.agent, now: NOW, dryRun: false });
    expect(first).toMatchObject({ status: "published", candidate: { id: "b", publishedUrl: "https://x.com/carloos_dev/status/p1" } });
    const second = await publishDue({ x, store, log, agent: config.agent, now: new Date(NOW.getTime() + 30 * 60_000), dryRun: false });
    expect(second).toEqual({ status: "waiting", reason: "last post less than 120 min ago" });
    expect(x.posted).toEqual(["draft b sobre agentes"]);
  });

  it("never publishes in dry-run or with auto-publish off, and expires stale candidates", async () => {
    const { store, log, config } = await setup((c) => { c.agent.posts.autoPublish = false; });
    await store.savePosts([candidate("old", 0.9, { createdAt: new Date(NOW.getTime() - 13 * 3_600_000).toISOString() }), candidate("new", 0.8)]);
    const x = new FakeX();
    expect(await publishDue({ x, store, log, agent: config.agent, now: NOW, dryRun: false })).toMatchObject({ status: "waiting" });
    expect((await store.loadPosts()).map((post) => post.status)).toEqual(["expired", "queued"]);
    const dry = await publishDue({ x, store, log, agent: { ...config.agent, posts: { ...config.agent.posts, autoPublish: true } }, now: NOW, dryRun: true });
    expect(dry).toMatchObject({ status: "dry-run", candidate: { id: "new" } });
    expect(x.posted).toEqual([]);
  });

  it("supports manual publish and skip, and caps posts per day", async () => {
    const { store, log, config } = await setup();
    const published = Array.from({ length: 6 }, (_, index) => candidate(`p${index}`, 1, { status: "published", decidedAt: new Date(NOW.getTime() - (index + 3) * 3_600_000).toISOString() }));
    expect(cadenceBlock(published, config.agent, NOW)).toBe("6 posts in the last 24h");
    await store.savePosts([candidate("m", 0.5), candidate("s", 0.5)]);
    const x = new FakeX();
    expect(await publishCandidate({ x, store, log, agent: config.agent, now: NOW, dryRun: false }, "m")).toMatchObject({ status: "published" });
    await skipCandidate({ store, log, now: NOW }, "s");
    expect((await store.loadPosts()).map((post) => post.status)).toEqual(["published", "skipped"]);
    await expect(publishCandidate({ x, store, log, agent: config.agent, now: NOW, dryRun: false }, "s")).rejects.toThrow("is skipped");
  });
});
