import { describe, expect, it } from "vitest";
import { nextRun, parseHours } from "./scheduler.mjs";

describe("autopost scheduler", () => {
  it("parses hour lists and ranges", () => {
    expect([...parseHours("1,4,7-9")]).toEqual([1, 4, 7, 8, 9]);
    expect([...parseHours("8-22/2")]).toEqual([8, 10, 12, 14, 16, 18, 20, 22]);
    expect([...parseHours("0-23/3")]).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
    expect(() => parseHours("8-22/0")).toThrow();
    expect(() => parseHours("25")).toThrow();
    expect(() => parseHours("9-7")).toThrow();
    expect(() => parseHours("")).toThrow();
  });

  it("finds the next scheduled hour in the configured time zone", () => {
    const hours = parseHours("1,4,7-23");
    // 22:50 in São Paulo (UTC-3) -> 23:00 the same day.
    expect(nextRun(new Date("2026-09-29T01:50:00Z"), hours, "America/Sao_Paulo").toISOString()).toBe("2026-09-29T02:00:00.000Z");
    // 23:10 -> 01:00, skipping midnight.
    expect(nextRun(new Date("2026-09-29T02:10:00Z"), hours, "America/Sao_Paulo").toISOString()).toBe("2026-09-29T04:00:00.000Z");
    // 04:00 exactly -> 07:00, never the current hour again.
    expect(nextRun(new Date("2026-09-29T07:00:00Z"), hours, "America/Sao_Paulo").toISOString()).toBe("2026-09-29T10:00:00.000Z");
  });
});
