import { defaultConfig } from "@open-x/daemon";
import { describe, expect, it } from "vitest";
import { normalizePostText, weightedLength, validatePostText, validateReplyText } from "../src/posts/validation.js";
import { relationshipScore } from "../src/relationships/authors.js";
import { summarizeUsage } from "../src/llm.js";
import { freshnessScore, scorePost, scoreReply, similarity } from "../src/scoring/scores.js";
import { NOW } from "./helpers.js";

const scoring = defaultConfig().agent.scoring;

describe("scores", () => {
  it("decays freshness by half-life", () => {
    expect(freshnessScore(NOW.toISOString(), NOW, 6)).toBe(1);
    expect(freshnessScore(new Date(NOW.getTime() - 6 * 3_600_000).toISOString(), NOW, 6)).toBeCloseTo(0.5);
    expect(freshnessScore("not a date", NOW, 6)).toBe(0);
  });

  it("weights replies 35/30/20/15 by default and adds the relationship boost", () => {
    const verdict = scoreReply({ relevance: 1, value: 0, conversation: 0, freshness: 0, relationship: 0 }, { ...scoring.reply, minValue: 0, minScore: 0 });
    expect(verdict.score).toBeCloseTo(0.35);
    const all = scoreReply({ relevance: 0.9, value: 0.8, conversation: 0.7, freshness: 0.5, relationship: 1 }, scoring.reply);
    expect(all.score).toBeCloseTo(0.35 * 0.9 + 0.3 * 0.8 + 0.2 * 0.7 + 0.15 * 0.5 + 0.05);
    expect(all.accept).toBe(true);
  });

  it("names the rule that rejected a reply", () => {
    expect(scoreReply({ relevance: 0.2, value: 1, conversation: 1, freshness: 1, relationship: 0 }, scoring.reply)).toMatchObject({ accept: false, reason: "relevance too low" });
    expect(scoreReply({ relevance: 1, value: 0.1, conversation: 1, freshness: 1, relationship: 0 }, scoring.reply)).toMatchObject({ accept: false, reason: "no value to add" });
    expect(scoreReply({ relevance: 0.6, value: 0.6, conversation: 0.1, freshness: 0.1, relationship: 0 }, scoring.reply)).toMatchObject({ accept: false, reason: "score below 0.7" });
  });

  it("penalises and rejects duplicate posts", () => {
    const good = scorePost({ relevance: 0.9, originality: 0.8, quality: 0.8, duplication: 0 }, scoring.post);
    expect(good).toMatchObject({ accept: true });
    expect(good.score).toBeCloseTo(0.4 * 0.9 + 0.35 * 0.8 + 0.25 * 0.8);
    expect(scorePost({ relevance: 0.9, originality: 0.8, quality: 0.8, duplication: 0.6 }, scoring.post)).toMatchObject({ accept: false, reason: "duplicate of a recent post" });
    expect(scorePost({ relevance: 0.9, originality: 0.8, quality: 0.8, duplication: 0.3 }, scoring.post).score).toBeCloseTo(good.score - 0.15);
  });

  it("measures word similarity ignoring accents", () => {
    expect(similarity("distribuição importa", "distribuicao importa")).toBe(1);
    expect(similarity("agents", "postgres")).toBe(0);
  });

  it("builds relationship scores from interactions and recency", () => {
    const base = { username: "a", name: "A", topics: [], followedByMe: null, seenCount: 1, interactionCount: 0, firstSeenAt: NOW.toISOString(), lastSeenAt: NOW.toISOString(), lastInteractionAt: null, lastReplyAt: null, relationshipScore: 0 };
    expect(relationshipScore(base, NOW)).toBe(0);
    expect(relationshipScore({ ...base, interactionCount: 5, lastInteractionAt: NOW.toISOString(), followedByMe: true }, NOW)).toBeCloseTo(1);
    expect(relationshipScore({ ...base, interactionCount: 1, lastInteractionAt: NOW.toISOString() }, NOW)).toBeCloseTo(0.6 / 5 + 0.2);
  });
});

describe("text validation", () => {
  it("counts length like X and rejects banned patterns and mentions", () => {
    expect(weightedLength("ação 🤖")).toBe(7);
    expect(weightedLength("veja https://example.com/a/very/long/path")).toBe(28);
    expect(validatePostText("cada vez mais acho que distribuição importa")).toBeNull();
    expect(validatePostText("x".repeat(281))).toMatch(/too long/);
    expect(validatePostText("lançamos 🚀")).toMatch(/banned/);
    expect(validatePostText("agents #AI")).toMatch(/banned/);
    expect(validatePostText("concordo com o @dhh")).toMatch(/mentions/);
  });

  it("keeps posts in one paragraph and rejects hedged endings", () => {
    expect(normalizePostText("primeira ideia\n\nsegunda  ideia\n")).toBe("primeira ideia segunda ideia");
    expect(validatePostText("se só manda o erro de volta pro prompt e reza, sla")).toBe("ends hedging");
    expect(validatePostText("sla, acho que agente sem sandbox é problema certo")).toBeNull();
    expect(validatePostText("quem não sabe debugar o que o agente fez vai sofrer")).toBeNull();
  });

  it("drops replies that only praise or agree", () => {
    for (const generic of ["Great post!", "totally agree", "concordo demais", "so true 🔥", "isso"]) expect(validateReplyText(generic)).toBe("generic reply");
    expect(validateReplyText("in Postgres a partial index on status = 'pending' keeps that queue scan cheap")).toBeNull();
  });
});

describe("usage summary", () => {
  it("adds calls, tokens including cache, and cost per day and step", () => {

    const entry = (at: string, label: string, costUsd: number) => ({ at, label, model: "m", inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 1000, costUsd, durationMs: 1 });
    const summary = summarizeUsage([entry("2026-09-29T01:00:00Z", "classify-posts", 0.1), entry("2026-09-29T02:00:00Z", "draft-post", 0.05), entry("2026-09-30T01:00:00Z", "classify-posts", 0.1)]);
    expect(summary.total).toEqual({ calls: 3, inputTokens: 3330, outputTokens: 15, costUsd: expect.closeTo(0.25) });
    expect(summary.byDay["2026-09-29"]?.calls).toBe(2);
    expect(summary.byLabel["classify-posts"]).toMatchObject({ calls: 2, costUsd: expect.closeTo(0.2) });
  });
});
