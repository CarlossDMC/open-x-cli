import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, type Config } from "@open-x/daemon";
import type { Notification, Tweet } from "@open-x/shared";
import type { z } from "zod";
import type { Llm } from "../src/llm.js";
import { decisionLog } from "../src/log.js";
import { AgentStore } from "../src/store.js";
import type { ContentItem, SourceName, XGateway } from "../src/types.js";

export const NOW = new Date("2026-09-29T15:00:00Z");

export function tweet(id: string, handle: string, text: string, extra: Partial<Tweet> = {}): Tweet {
  return {
    id, url: `https://x.com/${handle}/status/${id}`, author: { handle, name: handle.toUpperCase() }, text,
    created_at: new Date(NOW.getTime() - 60 * 60_000).toISOString(), media: [],
    metrics: { likes: 50, reposts: 1, replies: 3, views: 1000 }, ...extra
  };
}

export function item(tweetValue: Tweet, source: SourceName): ContentItem {
  return { tweet: tweetValue, source, collectedAt: NOW.toISOString() };
}

type Handler = (prompt: string) => unknown;

/** Answers by prompt kind; each handler receives the full prompt so tests can key on item ids. */
export class FakeLlm implements Llm {
  calls: string[] = [];
  constructor(private readonly handlers: Partial<Record<"classifyPosts" | "draft" | "classifyReplies" | "suggest", Handler>>) {}

  async complete<T>(prompt: string, schema: z.ZodType<T>): Promise<T> {
    const kind = prompt.includes("INSPIRAÇÃO") ? "classifyPosts" : prompt.includes("Escreva UM post") ? "draft"
      : prompt.includes("ENTRAR NA CONVERSA") ? "classifyReplies" : prompt.includes("Sugira até") ? "suggest" : undefined;
    if (!kind) throw new Error("unexpected prompt");
    this.calls.push(kind);
    const handler = this.handlers[kind];
    if (!handler) throw new Error(`no handler for ${kind}`);
    return schema.parse(handler(prompt));
  }
}

export class FakeX implements XGateway {
  posted: string[] = [];
  replied: Array<{ tweetId: string; text: string }> = [];
  searches: string[] = [];
  constructor(private readonly data: { timeline?: Tweet[]; search?: (query: string) => Tweet[]; notifications?: Notification[]; failSearch?: boolean } = {}) {}
  async timeline(): Promise<Tweet[]> { return this.data.timeline ?? []; }
  async search(query: string): Promise<Tweet[]> {
    this.searches.push(query);
    if (this.data.failSearch) throw new Error("TIMEOUT: search");
    return this.data.search?.(query) ?? [];
  }
  async notifications(): Promise<Notification[]> { return this.data.notifications ?? []; }
  async post(text: string): Promise<Tweet> { this.posted.push(text); return tweet(`p${this.posted.length}`, "carloos_dev", text); }
  async reply(tweetId: string, text: string): Promise<Tweet> { this.replied.push({ tweetId, text }); return tweet(`r${this.replied.length}`, "carloos_dev", text, { in_reply_to: tweetId }); }
}

export async function setup(overrides: (config: Config) => void = () => undefined) {
  const store = new AgentStore(await mkdtemp(join(tmpdir(), "open-x-agent-")));
  const lines: string[] = [];
  const log = decisionLog(store, (line) => lines.push(line), () => NOW);
  const config = defaultConfig();
  overrides(config);
  const context = { personality: "persona de teste", agent: config.agent, now: NOW };
  return { store, lines, log, config, context };
}
