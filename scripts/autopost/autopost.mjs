#!/usr/bin/env node
// Generates one post with `claude -p` (read-only X tools) and publishes it through the open-x CLI.
// Sources alternate between a search of international tech posts and the home timeline.
//
//   node scripts/autopost/autopost.mjs            publish
//   node scripts/autopost/autopost.mjs --dry-run  generate and validate only
//
// Environment: AUTOPOST_CLAUDE (claude binary), AUTOPOST_MODEL (optional model), AUTOPOST_SOURCE (force search|timeline),
// AUTOPOST_MCP_CONFIG (MCP config file for claude; when unset the open-x server registered for this project is used),
// AUTOPOST_DISCORD=0 (do not report runs to the Discord webhook configured in config.json).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DAEMON_MODULE = join(HERE, "..", "..", "packages", "daemon", "dist", "index.js");
const PROJECT_DIR = join(HERE, "..", "..");
const CLI = join(PROJECT_DIR, "packages", "cli", "dist", "bin.js");
const STATE_DIR = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "open-x");
const LOG = join(STATE_DIR, "autopost.jsonl");
const CLAUDE = process.env.AUTOPOST_CLAUDE ?? (existsSync(join(homedir(), ".local", "bin", "claude")) ? join(homedir(), ".local", "bin", "claude") : "claude");
const MCP_CONFIG = process.env.AUTOPOST_MCP_CONFIG;
const DRY_RUN = process.argv.includes("--dry-run");
const MAX_WEIGHTED_LENGTH = 280;
const BANNED = [/🚀/u, /(^|\s)#\p{L}/u, /game.?changer/i, /revolution/i, /the future is here/i, /\b10x\b/i, /thread\s*🧵/u, /👇/u, /grateful to announce|thrilled to share/i];

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    post: { type: ["string", "null"] },
    topic: { type: "string" },
    based_on: { type: "array", items: { type: "string" } },
    reason: { type: "string" }
  },
  required: ["post", "topic", "based_on", "reason"],
  additionalProperties: false
};

function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = execFile(command, args, { cwd: PROJECT_DIR, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr, error });
    });
    // claude -p otherwise waits for piped input before starting.
    child.stdin?.end();
  });
}

async function readLog() {
  try {
    return (await readFile(LOG, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

const COLORS = { posted: 0x2ecc71, generated: 0xf1c40f, rejected: 0xe67e22, skipped: 0x95a5a6, error: 0xe74c3c };

function clip(text, limit) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** Discord embed for a run; errors and an unavailable daemon go to the health category, everything else to actions. */
export function discordReport(entry) {
  const unavailable = entry.status === "skipped" && entry.reason === "daemon not running or X not logged in";
  const titles = {
    posted: "autopost: publicado",
    generated: "autopost (dry-run): rascunho",
    rejected: "autopost: rascunho rejeitado pela validação",
    skipped: unavailable ? "autopost: daemon indisponível" : "autopost: nada publicado nesta hora",
    error: "autopost: erro"
  };
  const fields = [
    { name: "fonte", value: entry.source === "search" ? "busca internacional" : "timeline", inline: true },
    ...(entry.topic ? [{ name: "assunto", value: clip(entry.topic, 256), inline: true }] : []),
    ...(entry.based_on?.length ? [{ name: "baseado em", value: clip(entry.based_on.slice(0, 3).join("\n"), 1024) }] : []),
    ...(entry.reason ? [{ name: entry.status === "rejected" || entry.status === "error" ? "motivo" : "por quê", value: clip(entry.reason, 1024) }] : []),
    ...(entry.detail ? [{ name: "detalhe", value: clip(typeof entry.detail === "string" ? entry.detail : JSON.stringify(entry.detail), 1024) }] : [])
  ];
  return {
    category: entry.status === "error" || unavailable ? "health" : "actions",
    embed: {
      title: titles[entry.status] ?? `autopost: ${entry.status}`,
      ...(entry.post ? { description: clip(entry.post, 4000) } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      color: COLORS[entry.status] ?? 0x95a5a6,
      fields,
      timestamp: new Date().toISOString()
    }
  };
}

async function notifyDiscord(entry) {
  if (process.env.AUTOPOST_DISCORD === "0") return;
  try {
    const { DiscordNotifier, loadConfig } = await import(DAEMON_MODULE);
    const config = await loadConfig();
    if (!config.discord.webhookUrl) return;
    const { category, embed } = discordReport(entry);
    await new DiscordNotifier(config.discord).send(category, embed);
  } catch (error) {
    process.stderr.write(`discord report failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/** Appends the run to autopost.jsonl and reports it to Discord. */
async function log(entry) {
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  await appendFile(LOG, `${JSON.stringify({ at: new Date().toISOString(), dry_run: DRY_RUN, ...entry })}\n`, { mode: 0o600 });
  await notifyDiscord(entry);
}

/** X's weighted length: URLs count 23, characters outside Latin/basic ranges (emoji, CJK) count 2. */
export function weightedLength(text) {
  const withoutUrls = text.replace(/https?:\/\/\S+/g, "");
  const urls = (text.match(/https?:\/\/\S+/g) ?? []).length;
  let length = urls * 23;
  for (const char of withoutUrls) length += char.codePointAt(0) > 0x10ff ? 2 : 1;
  return length;
}

function words(text) {
  return new Set(text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").match(/\p{L}{3,}/gu) ?? []);
}

function similarity(a, b) {
  const left = words(a);
  const right = words(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

export function validatePost(text, recent) {
  const trimmed = text.trim();
  if (!trimmed) return "empty post";
  if (weightedLength(trimmed) > MAX_WEIGHTED_LENGTH) return `too long (${weightedLength(trimmed)} > ${MAX_WEIGHTED_LENGTH})`;
  const banned = BANNED.find((pattern) => pattern.test(trimmed));
  if (banned) return `contains a banned pattern: ${banned}`;
  if (/@\w/.test(trimmed)) return "mentions another account";
  const similar = recent.find((previous) => similarity(previous, trimmed) >= 0.5);
  if (similar) return `too similar to a recent post: "${similar}"`;
  return null;
}

function sourceInstructions(source) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (source === "search") {
    return [
      "Use a tool search_posts para ver o que a galera gringa de tech está falando hoje.",
      `Base sugerida da busca: lang:en min_faves:300 -filter:replies since:${since}, combinada com um tema (por exemplo AI, LLM, agents, startup, SaaS, devtools, programming, Claude, OpenAI).`,
      "Faça no máximo 3 buscas com temas diferentes, com count entre 20 e 40, e escolha um assunto que o Carlos comentaria."
    ].join("\n");
  }
  return [
    "Use a tool read_timeline (count 40) para ver o que está rolando na timeline do Carlos.",
    "Ignore anúncios, memes sem relação com tech e política. Escolha um assunto de tecnologia, programação, IA, startups ou produto que o Carlos comentaria."
  ].join("\n");
}

async function main() {
  const history = await readLog();
  const posted = history.filter((entry) => entry.status === "posted");
  const recent = posted.slice(-15).map((entry) => entry.post);
  const lastSource = [...history].reverse().find((entry) => entry.source)?.source;
  const source = process.env.AUTOPOST_SOURCE ?? (lastSource === "search" ? "timeline" : "search");

  const status = await run(process.execPath, [CLI, "status", "--json"], 60_000);
  const statusResult = (() => { try { return JSON.parse(status.stdout); } catch { return undefined; } })();
  if (!statusResult?.ok || statusResult.data.status.loggedIn !== true) {
    await log({ status: "skipped", source, reason: "daemon not running or X not logged in", detail: status.stdout.trim() || status.stderr.trim() });
    process.exitCode = 2;
    return;
  }

  const template = await readFile(join(HERE, "prompt.md"), "utf8");
  const prompt = template
    .replace("{{SOURCE}}", source === "search" ? "busca de posts internacionais de tech" : "timeline do Carlos")
    .replace("{{NOW}}", new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))
    .replace("{{SOURCE_INSTRUCTIONS}}", sourceInstructions(source))
    .replace("{{RECENT_POSTS}}", recent.length ? recent.map((text) => `- ${text.replace(/\n+/g, " / ")}`).join("\n") : "- (nenhum ainda)");

  const tools = ["mcp__open-x__get_status", source === "search" ? "mcp__open-x__search_posts" : "mcp__open-x__read_timeline"];
  const args = ["-p", prompt, "--output-format", "json", "--json-schema", JSON.stringify(OUTPUT_SCHEMA), "--allowedTools", ...tools,
    "--disallowedTools", "mcp__open-x__create_post", "mcp__open-x__reply_to_post", "mcp__open-x__send_discord_notification", "Bash", "Edit", "Write",
    ...(MCP_CONFIG ? ["--mcp-config", MCP_CONFIG, "--strict-mcp-config"] : []),
    ...(process.env.AUTOPOST_MODEL ? ["--model", process.env.AUTOPOST_MODEL] : [])];
  const generation = await run(CLAUDE, args, 15 * 60_000);
  let output;
  try {
    const parsed = JSON.parse(generation.stdout);
    if (parsed.is_error) throw new Error(parsed.result ?? "claude reported an error");
    output = parsed.structured_output ?? JSON.parse(parsed.result);
  } catch (error) {
    await log({ status: "error", source, reason: `generation failed: ${error.message}`, detail: (generation.stderr || generation.stdout).slice(0, 2000) });
    process.exitCode = 1;
    return;
  }

  if (output.post === null) {
    await log({ status: "skipped", source, topic: output.topic, reason: output.reason });
    process.stdout.write(`${JSON.stringify({ status: "skipped", source, ...output })}\n`);
    return;
  }

  const text = output.post.trim();
  const invalid = validatePost(text, recent);
  if (invalid) {
    await log({ status: "rejected", source, post: text, topic: output.topic, based_on: output.based_on, reason: invalid });
    process.stdout.write(`${JSON.stringify({ status: "rejected", source, post: text, reason: invalid })}\n`);
    return;
  }

  if (DRY_RUN) {
    await log({ status: "generated", source, post: text, topic: output.topic, based_on: output.based_on, reason: output.reason });
    process.stdout.write(`${JSON.stringify({ status: "generated", source, post: text, topic: output.topic, based_on: output.based_on, reason: output.reason })}\n`);
    return;
  }

  const publish = await run(process.execPath, [CLI, "post", text, "--json"], 10 * 60_000);
  const result = (() => { try { return JSON.parse(publish.stdout); } catch { return undefined; } })();
  if (result?.ok) {
    await log({ status: "posted", source, post: text, topic: output.topic, based_on: output.based_on, reason: output.reason, url: result.data.tweet.url });
    process.stdout.write(`${JSON.stringify({ status: "posted", url: result.data.tweet.url, post: text })}\n`);
  } else {
    await log({ status: "error", source, post: text, reason: "publish failed", detail: result?.error ?? (publish.stderr || publish.stdout).slice(0, 2000) });
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
