import type { ErrorInfo, Notification, Result } from "@open-x/shared";
import type { Config } from "./config.js";

export type NotificationCategory = keyof Config["discord"]["events"];

export interface DiscordEmbed {
  title: string;
  description?: string;
  url?: string;
  color: number;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  timestamp: string;
}

export interface DiscordNotifierOptions {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

function assertWebhook(value: string): URL {
  const url = new URL(value);
  const validHost = url.hostname === "discord.com" || url.hostname === "discordapp.com" || url.hostname.endsWith(".discord.com");
  if (url.protocol !== "https:" || !validHost || !url.pathname.startsWith("/api/webhooks/")) throw new Error("Invalid Discord webhook URL");
  return url;
}

export class DiscordNotifier {
  private readonly fetchImplementation: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly now: () => number;
  private readonly healthStates = new Map<string, { value: string; sentAt: number }>();

  constructor(private readonly config: Config["discord"], options: DiscordNotifierOptions = {}) {
    this.fetchImplementation = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.now = options.now ?? Date.now;
  }

  async send(category: NotificationCategory, embed: DiscordEmbed): Promise<void> {
    if (!this.config.events[category] || !this.config.webhookUrl) return;
    const url = assertWebhook(this.config.webhookUrl);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await this.fetchImplementation(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ embeds: [embed] }),
        signal: AbortSignal.timeout(10_000)
      });
      if (response.ok) return;
      if (response.status === 429 && attempt < 2) {
        const body = await response.json().catch(() => ({})) as { retry_after?: unknown };
        const seconds = typeof body.retry_after === "number" ? body.retry_after : 1;
        await this.sleep(Math.max(0, seconds * 1000));
        continue;
      }
      throw new Error(`Discord webhook returned HTTP ${response.status}`);
    }
  }

  async manual(text: string): Promise<void> {
    await this.send("manual", { title: "open-x message", description: text, color: 0x5865f2, timestamp: new Date(this.now()).toISOString() });
  }

  async action(result: Result): Promise<void> {
    const embed: DiscordEmbed = result.ok
      ? { title: "X action succeeded", color: 0x57f287, timestamp: new Date(this.now()).toISOString(), ...this.successLink(result) }
      : { title: "X action failed", description: result.error.message, color: 0xed4245, fields: [{ name: "Error", value: result.error.code }], timestamp: new Date(this.now()).toISOString() };
    await this.send("actions", embed);
  }

  async health(key: string, value: string, error?: ErrorInfo): Promise<void> {
    const previous = this.healthStates.get(key);
    const now = this.now();
    if (previous?.value === value && now - previous.sentAt < 300_000) return;
    this.healthStates.set(key, { value, sentAt: now });
    await this.send("health", {
      title: `open-x health: ${value}`,
      ...(error ? { description: error.message } : {}),
      color: error ? 0xfee75c : 0x57f287,
      ...(error ? { fields: [{ name: "Error", value: error.code }] } : {}),
      timestamp: new Date(now).toISOString()
    });
  }

  async xEvent(notification: Notification): Promise<void> {
    await this.send("x_events", {
      title: `${notification.type} from @${notification.actor.handle}`,
      ...(notification.tweet ? { description: notification.tweet.text } : {}),
      ...(notification.tweet ? { url: notification.tweet.url } : {}),
      color: 0x1d9bf0,
      timestamp: notification.created_at || new Date(this.now()).toISOString()
    });
  }

  private successLink(result: Result): Pick<DiscordEmbed, "description" | "url"> {
    if (!result.ok || !("tweet" in result.data)) return {};
    return { description: result.data.tweet.text, url: result.data.tweet.url };
  }
}
