#!/usr/bin/env node
import { Command as CliProgram, Option } from "commander";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin } from "node:process";
import { fileURLToPath } from "node:url";
import { BrowserController, importCookies, resolveBrowserProfile, runInteractiveLogin, runModeDiagnostics, type BrowserMode, type ExportedCookie } from "@open-x/browser";
import { DiscordNotifier, ensureToken, loadConfig, resolvePaths, saveConfig } from "@open-x/daemon";
import { DaemonClient, DaemonUnavailableError, type CommandInput } from "./client.js";
import { registerAgentCommands } from "./agent.js";
import { printResult } from "./output.js";
import { startDaemon, stopDaemon } from "./daemon-process.js";

async function send(command: CommandInput, json: boolean): Promise<void> {
  await ensureToken();
  const config = await loadConfig();
  try {
    const result = await new DaemonClient({ port: config.port, token: config.token }).command(command);
    process.exitCode = printResult(result, json);
  } catch (error) {
    if (error instanceof DaemonUnavailableError) {
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: { code: "DAEMON_DOWN", message: error.message } })}\n`);
      else process.stderr.write(`DAEMON_DOWN: ${error.message}. Start it with \`x daemon start\`.\n`);
      process.exitCode = 10;
      return;
    }
    throw error;
  }
}

const program = new CliProgram().name("x").description("Automate your X account through a persistent headless browser").version("0.2.0");
const jsonOption = new Option("--json", "print stable JSON output").default(false);

program.command("setup").description("check and initialize first-run configuration").action(async () => {
  await ensureToken();
  if (!(await BrowserController.installed())) {
    process.stdout.write("Playwright Chromium is not installed. Run `x browser install` and then `x browser login`.\n");
    process.exitCode = 3;
    return;
  }
  process.stdout.write("Configuration and Playwright Chromium are ready.\n");
});

const browser = program.command("browser").description("manage the persistent Playwright browser");
browser.command("install").description("download Playwright Chromium").action(async () => {
  const cli = fileURLToPath(new URL("../../browser/node_modules/playwright/cli.js", import.meta.url));
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "install", "chromium"], { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (value) => resolve(value ?? 1));
  });
  if (code !== 0) throw new Error(`Playwright browser installation failed with exit code ${code}`);
});
browser.command("login").description("open the persistent browser for interactive X login").action(async () => {
  await ensureToken();
  await stopDaemon();
  process.stdout.write("A browser window will open. Log in to X; it closes automatically when the login is detected.\n");
  await runInteractiveLogin(resolvePaths().browserProfile, resolveBrowserProfile((await loadConfig()).browser.profile));
  process.stdout.write("X login saved in the persistent browser profile.\n");
});
browser.command("import-cookies").description("import exported X cookies into the persistent profile")
  .option("--stdin", "read cookie JSON from standard input")
  .action(async (options: { stdin?: boolean }) => {
    if (!options.stdin) throw new Error("Use --stdin so authentication cookies are not exposed in process arguments");
    await stopDaemon();
    let input = "";
    for await (const chunk of stdin) input += String(chunk);
    const parsed: unknown = JSON.parse(input);
    if (!Array.isArray(parsed)) throw new Error("Cookie input must be a JSON array");
    const count = await importCookies(resolvePaths().browserProfile, parsed as ExportedCookie[], resolveBrowserProfile((await loadConfig()).browser.profile));
    process.stdout.write(`${count} cookies imported into the persistent browser profile.\n`);
  });
browser.command("diagnose").description("check the configured browser profile against a local diagnostic page and print a JSON report")
  .addOption(new Option("--mode <mode>", "modes to run; both also compares headed with headless").choices(["both", "headless", "headed"]).default("both"))
  .action(async (options: { mode: "both" | BrowserMode }) => {
    if (!(await BrowserController.installed())) throw new Error("Playwright Chromium is not installed. Run `x browser install`.");
    const config = await loadConfig();
    const modes: BrowserMode[] = options.mode === "both" ? ["headless", "headed"] : [options.mode];
    const report = await runModeDiagnostics({ profile: resolveBrowserProfile(config.browser.profile), modes });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.consistent) process.exitCode = 1;
  });

program.command("status").addOption(jsonOption).action(async ({ json }: { json: boolean }) => send({ type: "status" }, json));
program.command("timeline").option("--count <number>", "number of posts", "20").addOption(jsonOption).action(async ({ count, json }: { count: string; json: boolean }) => {
  const parsed = Number.parseInt(count, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new Error("--count must be between 1 and 100");
  await send({ type: "timeline", count: parsed }, json);
});
program.command("notifications").option("--count <number>", "number of notifications", "20").option("--mentions-only").addOption(jsonOption).action(async ({ count, mentionsOnly, json }: { count: string; mentionsOnly?: boolean; json: boolean }) => {
  const parsed = Number.parseInt(count, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new Error("--count must be between 1 and 100");
  await send({ type: "notifications", count: parsed, mentionsOnly: mentionsOnly ?? false }, json);
});
program.command("search").argument("<query>", "X search query; operators such as lang:en and min_faves:500 are supported")
  .option("--count <number>", "number of posts", "20").option("--latest", "newest posts instead of X's top results").addOption(jsonOption)
  .action(async (query: string, options: { count: string; latest?: boolean; json: boolean }) => {
    const parsed = Number.parseInt(options.count, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new Error("--count must be between 1 and 100");
    await send({ type: "search", query, count: parsed, sort: options.latest ? "latest" : "top" }, options.json);
  });
program.command("post").argument("<text>").option("--media <path>", "media file", (value: string, previous: string[]) => [...previous, value], []).option("--dry-run", "validate composer input without publishing").addOption(jsonOption).action(async (text: string, options: { media: string[]; dryRun?: boolean; json: boolean }) => {
  if (text.length === 0 || text.length > 280) throw new Error("Post text must contain 1 to 280 characters");
  if (options.media.length > 4) throw new Error("At most four media files are allowed");
  if (options.dryRun && options.media.length > 0) throw new Error("Media is not supported in dry-run mode");
  await send({ type: "post", text, mediaPaths: options.media, dryRun: options.dryRun ?? false }, options.json);
});
program.command("reply").argument("<tweet-url-or-id>").argument("<text>").option("--media <path>", "media file", (value: string, previous: string[]) => [...previous, value], []).option("--dry-run", "validate composer input without publishing").addOption(jsonOption).action(async (target: string, text: string, options: { media: string[]; dryRun?: boolean; json: boolean }) => {
  const id = target.match(/status\/(\d+)/)?.[1] ?? target;
  if (!/^\d+$/.test(id)) throw new Error("Reply target must be a tweet ID or status URL");
  if (options.media.length > 4) throw new Error("At most four media files are allowed");
  if (options.dryRun && options.media.length > 0) throw new Error("Media is not supported in dry-run mode");
  await send({ type: "reply", tweetId: id, text, mediaPaths: options.media, dryRun: options.dryRun ?? false }, options.json);
});
program.command("notify").argument("<text>").addOption(jsonOption).action(async (text: string, options: { json: boolean }) => send({ type: "notify", text }, options.json));
registerAgentCommands(program);
const personality = program.command("personality").description("manage the writing personality exposed to AI agents");
personality.command("set")
  .argument("[prompt]")
  .option("--file <path>", "read the system prompt from a UTF-8 file")
  .action(async (prompt: string | undefined, options: { file?: string }) => {
    if ((prompt === undefined) === (options.file === undefined)) throw new Error("Provide either a prompt argument or --file, but not both");
    const systemPrompt = options.file === undefined ? prompt ?? "" : await readFile(options.file, "utf8");
    if (!systemPrompt.trim()) throw new Error("The personality prompt cannot be empty");
    if (systemPrompt.length > 20_000) throw new Error("The personality prompt cannot exceed 20,000 characters");
    const config = await loadConfig();
    await saveConfig({ ...config, personality: { systemPrompt } });
    process.stdout.write("Personality prompt saved. Restart the MCP server to apply it.\n");
  });
personality.command("show").option("--json").action(async (options: { json?: boolean }) => {
  const { personality: current } = await loadConfig();
  process.stdout.write(options.json ? `${JSON.stringify(current)}\n` : current.systemPrompt ? `${current.systemPrompt}\n` : "No personality prompt configured.\n");
});
personality.command("clear").action(async () => {
  const config = await loadConfig();
  await saveConfig({ ...config, personality: { systemPrompt: "" } });
  process.stdout.write("Personality prompt cleared.\n");
});
const discord = program.command("discord").description("configure and test Discord notifications");
discord.command("configure")
  .argument("[webhook-url]")
  .option("--stdin", "read the webhook URL without exposing it in process arguments")
  .action(async (webhookArgument: string | undefined, options: { stdin?: boolean }) => {
    if ((webhookArgument === undefined) === (options.stdin !== true)) throw new Error("Provide either a webhook URL or --stdin, but not both");
    let webhookUrl = webhookArgument;
    if (options.stdin) {
      const reader = createInterface({ input: stdin, terminal: false });
      webhookUrl = await reader.question("");
      reader.close();
    }
    const parsed = new URL(webhookUrl ?? "");
    const validHost = parsed.hostname === "discord.com" || parsed.hostname === "discordapp.com" || parsed.hostname.endsWith(".discord.com");
    if (parsed.protocol !== "https:" || !validHost || !parsed.pathname.startsWith("/api/webhooks/")) throw new Error("Invalid Discord webhook URL");
    const config = await loadConfig();
    await saveConfig({ ...config, discord: { ...config.discord, webhookUrl: parsed.toString() } });
    process.stdout.write("Discord webhook saved.\n");
  });
discord.command("test").action(async () => {
  const config = await loadConfig();
  if (!config.discord.webhookUrl) throw new Error("Discord webhook is not configured");
  await new DiscordNotifier(config.discord).manual("✅ open-x Discord integration is working.");
  process.stdout.write("Discord test notification delivered.\n");
});
const daemon = program.command("daemon").description("manage the local daemon");
daemon.command("start").action(async () => { process.stdout.write(`${await startDaemon()}\n`); });
daemon.command("stop").action(async () => { process.stdout.write(`${await stopDaemon()}\n`); });

program.parseAsync().catch((error: unknown) => {
  process.stderr.write(`INVALID_INPUT: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
