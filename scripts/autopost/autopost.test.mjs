import { describe, expect, it } from "vitest";
import { validatePost, weightedLength } from "./autopost.mjs";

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
