import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config.js";
import { DiscordNotifier } from "../src/notifier.js";

describe("DiscordNotifier", () => {
  it("honors disabled categories without making a request", async () => {
    const request = vi.fn<typeof fetch>();
    const notifier = new DiscordNotifier(defaultConfig().discord, { fetch: request });
    await notifier.manual("hello");
    expect(request).not.toHaveBeenCalled();
  });

  it("honors Discord retry_after", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ retry_after: 0 }), { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const config = { ...defaultConfig().discord, webhookUrl: "https://discord.com/api/webhooks/id/token" };
    const notifier = new DiscordNotifier(config, { fetch: request, sleep: async () => undefined });
    await notifier.manual("hello");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
