import { describe, expect, it } from "vitest";
import { discordReport, validatePost, weightedLength } from "./autopost.mjs";

describe("autopost validation", () => {
  it("counts length the way X does", () => {
    expect(weightedLength("abc")).toBe(3);
    expect(weightedLength("ação")).toBe(4);
    expect(weightedLength("ok 🤖")).toBe(5);
    expect(weightedLength("veja https://example.com/a/very/long/path")).toBe(28);
  });

  it("rejects posts that break the personality rules or repeat recent posts", () => {
    expect(validatePost("cada vez mais acho que distribuição importa mais que código", [])).toBeNull();
    expect(validatePost("x".repeat(281), [])).toMatch(/too long/);
    expect(validatePost("lançamos hoje 🚀", [])).toMatch(/banned/);
    expect(validatePost("agents everywhere #AI", [])).toMatch(/banned/);
    expect(validatePost("concordo com o @dhh", [])).toMatch(/mentions/);
    expect(validatePost("cada vez mais acho que distribuição importa mais que programação", ["cada vez mais acho que distribuição importa mais que código"])).toMatch(/similar/);
  });
});

describe("autopost discord report", () => {
  it("sends drafts and posts to actions with the text, and failures to health", async () => {
    const draft = discordReport({ status: "generated", source: "search", post: "texto", topic: "agents", based_on: ["https://x.com/a/status/1"], reason: "porque sim" });
    expect(draft.category).toBe("actions");
    expect(draft.embed).toMatchObject({ title: "autopost (dry-run): rascunho", description: "texto" });
    expect(draft.embed.fields.map((field) => field.name)).toEqual(["fonte", "assunto", "baseado em", "por quê"]);
    expect(discordReport({ status: "posted", source: "timeline", post: "x", url: "https://x.com/c/status/2" }).embed.url).toBe("https://x.com/c/status/2");
    expect(discordReport({ status: "error", source: "search", reason: "generation failed" }).category).toBe("health");
    expect(discordReport({ status: "skipped", source: "search", reason: "daemon not running or X not logged in" })).toMatchObject({ category: "health", embed: { title: "autopost: daemon indisponível" } });
    expect(discordReport({ status: "skipped", source: "search", reason: "nada bom" })).toMatchObject({ category: "actions", embed: { title: "autopost: nada publicado nesta hora" } });
    expect(discordReport({ status: "rejected", source: "search", post: "x".repeat(5000), reason: "too long" }).embed.description).toHaveLength(4000);
  });
});
