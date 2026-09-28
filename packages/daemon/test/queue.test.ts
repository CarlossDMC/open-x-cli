import { describe, expect, it } from "vitest";
import { SerialQueue } from "../src/queue.js";

describe("SerialQueue", () => {
  it("serializes work and prioritizes waiting interactive jobs", async () => {
    const queue = new SerialQueue();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = queue.enqueue(async () => { order.push("first"); await gate; });
    const background = queue.enqueue(async () => { order.push("background"); }, "background");
    const interactive = queue.enqueue(async () => { order.push("interactive"); });
    release();
    await Promise.all([first, background, interactive]);
    expect(order).toEqual(["first", "interactive", "background"]);
  });

  it("continues after a rejected job", async () => {
    const queue = new SerialQueue();
    const failure = queue.enqueue(async () => { throw new Error("broken"); });
    const success = queue.enqueue(async () => 42);
    await expect(failure).rejects.toThrow("broken");
    await expect(success).resolves.toBe(42);
  });
});
