import type { BrowserDriver } from "@open-x/browser";
import type { Result } from "@open-x/shared";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient } from "../../cli/src/client.js";
import { defaultConfig } from "../src/config.js";
import { DaemonServer } from "../src/server.js";

class FakeBrowser implements BrowserDriver {
  running = false;
  async start(): Promise<void> { this.running = true; }
  async stop(): Promise<void> { this.running = false; }
  async status(): Promise<{ browserRunning: boolean; loggedIn: boolean; headless: boolean }> {
    return { browserRunning: this.running, loggedIn: true, headless: true };
  }
  async timeline(): Promise<[]> { return []; }
  async search(): Promise<[]> { return []; }
  async notifications(): Promise<[]> { return []; }
  async post(id: string): Promise<Result> { return { id, ok: true, data: { validated: true } }; }
  async reply(id: string): Promise<Result> { return { id, ok: true, data: { validated: true } }; }
}

describe("daemon transport", () => {
  let daemon: DaemonServer | undefined;

  afterEach(async () => {
    await daemon?.stop();
    daemon = undefined;
  });

  it("authenticates clients and dispatches directly to the browser", async () => {
    const config = {
      ...defaultConfig(),
      port: 0,
      token: "a".repeat(64),
      watch: { ...defaultConfig().watch, enabled: false },
      rateLimit: { minDelaySec: 0, maxDelaySec: 0, maxActionsPerHour: 30 }
    };
    const browser = new FakeBrowser();
    daemon = new DaemonServer(config, { browser });
    const port = await daemon.start();
    const client = new DaemonClient({ port, token: config.token, timeoutMs: 2_000 });

    await expect(client.command({ type: "timeline", count: 5 })).resolves.toMatchObject({ ok: true, data: { tweets: [] } });
    await expect(client.command({ type: "status" })).resolves.toMatchObject({
      ok: true,
      data: { status: { browserRunning: true, loggedIn: true, headless: true } }
    });
  });
});
