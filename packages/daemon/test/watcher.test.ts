import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config.js";
import { DiscordNotifier } from "../src/notifier.js";
import { loadState } from "../src/state.js";
import { NotificationWatcher } from "../src/watcher.js";

const notification = (id: string) => ({ id, type: "mention" as const, actor: { handle: "alice", name: "Alice" }, created_at: "now" });

describe("NotificationWatcher", () => {
  it("records the first cursor without flooding and sends only newer items", async () => {
    const statePath = join(await mkdtemp(join(tmpdir(), "open-x-watcher-")), "state.json");
    const send = vi.spyOn(DiscordNotifier.prototype, "xEvent").mockResolvedValue(undefined);
    let values = [notification("1")];
    const watcher = new NotificationWatcher(defaultConfig().watch, {
      poll: async () => values,
      notifier: new DiscordNotifier(defaultConfig().discord),
      statePath
    });
    await watcher.pollNow();
    expect(send).not.toHaveBeenCalled();
    values = [notification("2"), notification("1")];
    await watcher.pollNow();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }));
    expect(await loadState(statePath)).toMatchObject({ lastNotificationId: "2" });
    send.mockRestore();
  });
});

describe("watcher failures", () => {
  it("reports poll failures instead of swallowing them", async () => {
    const errors: unknown[] = [];
    let fire: (() => void) | undefined;
    const watcher = new NotificationWatcher({ enabled: true, intervalMinutes: 10, types: ["mention"] }, {
      notifier: {} as never,
      poll: async () => { throw new Error("TIMEOUT"); },
      setTimer: (callback) => { fire = callback; return 0 as unknown as ReturnType<typeof setTimeout>; },
      onError: (error) => errors.push(error)
    });
    watcher.start();
    fire?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errors).toEqual([new Error("TIMEOUT")]);
    watcher.stop();
  });
});
