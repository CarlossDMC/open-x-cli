#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, GetPromptRequestSchema, ListPromptsRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { DaemonClient, type CommandInput } from "@open-x/cli";
import { ensureToken, loadConfig } from "@open-x/daemon";

const tools = [
  { name: "read_timeline", description: "Read the X home timeline", inputSchema: { type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 100, default: 20 } }, additionalProperties: false } },
  { name: "read_notifications", description: "Read X notifications", inputSchema: { type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 100, default: 20 }, mentions_only: { type: "boolean", default: false } }, additionalProperties: false } },
  {
    name: "search_posts",
    description: "Search X posts through the search page. Supports X search operators such as lang:en, min_faves:500, since:YYYY-MM-DD, -filter:replies and OR. sort=top returns X's ranked results; sort=latest the newest.",
    inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 500 }, count: { type: "integer", minimum: 1, maximum: 100, default: 20 }, sort: { type: "string", enum: ["top", "latest"], default: "top" } }, required: ["query"], additionalProperties: false }
  },
  { name: "create_post", description: "Create an X post through the browser UI", inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1 }, media: { type: "array", items: { type: "string" }, maxItems: 4, default: [] } }, required: ["text"], additionalProperties: false } },
  { name: "reply_to_post", description: "Reply to an X post through the browser UI", inputSchema: { type: "object", properties: { tweet_id: { type: "string", minLength: 1 }, text: { type: "string", minLength: 1 }, media: { type: "array", items: { type: "string" }, maxItems: 4, default: [] } }, required: ["tweet_id", "text"], additionalProperties: false } },
  { name: "get_status", description: "Get daemon, browser, and login status", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "send_discord_notification", description: "Send a manual Discord webhook notification", inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1, maxLength: 2000 } }, required: ["text"], additionalProperties: false } }
] as const;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${field} must be a non-empty string`);
  return value;
}

function media(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4 || value.some((item) => typeof item !== "string")) throw new Error("media must contain at most four file paths");
  return value as string[];
}

function commandFor(name: string, value: unknown): CommandInput {
  const input = record(value);
  switch (name) {
    case "read_timeline": return { type: "timeline", count: typeof input.count === "number" ? input.count : 20 };
    case "read_notifications": return { type: "notifications", count: typeof input.count === "number" ? input.count : 20, mentionsOnly: input.mentions_only === true };
    case "search_posts": return { type: "search", query: text(input.query, "query"), count: typeof input.count === "number" ? input.count : 20, sort: input.sort === "latest" ? "latest" : "top" };
    case "create_post": return { type: "post", text: text(input.text, "text"), mediaPaths: media(input.media), dryRun: false };
    case "reply_to_post": return { type: "reply", tweetId: text(input.tweet_id, "tweet_id"), text: text(input.text, "text"), mediaPaths: media(input.media), dryRun: false };
    case "get_status": return { type: "status" };
    case "send_discord_notification": return { type: "notify", text: text(input.text, "text") };
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

await ensureToken();
const config = await loadConfig();
const client = new DaemonClient({ port: config.port, token: config.token });
const server = new Server(
  { name: "open-x", version: "0.1.0" },
  {
    capabilities: { tools: {}, prompts: {} },
    ...(config.personality.systemPrompt ? { instructions: config.personality.systemPrompt } : {})
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...tools] }));
server.setRequestHandler(ListPromptsRequestSchema, async () => ({
  prompts: [{ name: "x_personality", title: "X account personality", description: "The configured voice and behavioral guidance for drafting X content" }]
}));
server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  if (request.params.name !== "x_personality") throw new Error(`Unknown prompt: ${request.params.name}`);
  const prompt = config.personality.systemPrompt || "No personality prompt is configured. Ask the user for writing guidance before drafting content.";
  return {
    description: "Apply this personality whenever drafting posts or replies for this X account.",
    messages: [{ role: "user", content: { type: "text", text: prompt } }]
  };
});
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const result = await client.command(commandFor(request.params.name, request.params.arguments));
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result) }],
      structuredContent: result,
      isError: !result.ok
    };
  } catch (error) {
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
