import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ClientCommandSchema, EXIT_CODES } from "../src/index.js";

describe("shared protocol", () => {
  it("validates commands strictly", () => {
    expect(ClientCommandSchema.parse({ id: randomUUID(), type: "timeline", count: 20 })).toBeTruthy();
    expect(() => ClientCommandSchema.parse({ id: randomUUID(), type: "timeline", count: 0 })).toThrow();
    expect(ClientCommandSchema.parse({ id: randomUUID(), type: "search", query: "  lang:en AI  ", count: 20, sort: "top" })).toMatchObject({ query: "lang:en AI" });
    expect(() => ClientCommandSchema.parse({ id: randomUUID(), type: "search", query: " ", count: 20, sort: "top" })).toThrow();
    expect(() => ClientCommandSchema.parse({ id: randomUUID(), type: "search", query: "AI", count: 20, sort: "hot" })).toThrow();
    expect(() => ClientCommandSchema.parse({ id: randomUUID(), type: "status", extra: true })).toThrow();
  });

  it("defines a distinct public exit code for every error", () => {
    expect(new Set(Object.values(EXIT_CODES)).size).toBe(Object.keys(EXIT_CODES).length);
  });
});
