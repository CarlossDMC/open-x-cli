import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { resolvePaths } from "./paths.js";

const SizeSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict();

/** Overrides merged into the browser package's default profile; see resolveBrowserProfile. */
const BrowserProfileSchema = z.object({
  name: z.string().min(1).optional(),
  userAgent: z.string().min(1).optional(),
  platform: z.string().min(1).optional(),
  locale: z.string().min(2).optional(),
  languages: z.array(z.string().min(2)).min(1).optional(),
  timezoneId: z.string().min(1).optional(),
  viewport: SizeSchema.optional(),
  screen: SizeSchema.optional(),
  deviceScaleFactor: z.number().positive().max(5).optional(),
  webgl: z.object({ vendor: z.string().optional(), renderer: z.string().optional() }).strict().optional(),
  permissions: z.array(z.string().min(1)).optional(),
  args: z.array(z.string().startsWith("--")).optional(),
  headlessMode: z.enum(["new", "shell"]).optional()
}).strict();

const EventsSchema = z.object({
  actions: z.boolean().default(true),
  health: z.boolean().default(true),
  x_events: z.boolean().default(true),
  manual: z.boolean().default(true)
}).strict();

export const ConfigSchema = z.object({
  port: z.number().int().min(1).max(65535).default(7457),
  token: z.string().min(32).or(z.literal("")).default(""),
  browser: z.object({
    headless: z.boolean().default(true),
    profile: BrowserProfileSchema.default({})
  }).strict().default({}),
  personality: z.object({
    systemPrompt: z.string().max(20_000).default("")
  }).strict().default({}),
  rateLimit: z.object({
    minDelaySec: z.number().nonnegative().default(20),
    maxDelaySec: z.number().nonnegative().default(90),
    maxActionsPerHour: z.number().int().positive().default(30)
  }).strict().default({}),
  watch: z.object({
    enabled: z.boolean().default(true),
    intervalMinutes: z.number().positive().default(10),
    types: z.array(z.enum(["mention", "reply", "like", "repost", "follow", "quote"])).default(["mention", "reply"])
  }).strict().default({}),
  discord: z.object({
    webhookUrl: z.string().url().or(z.literal("")).default(""),
    events: EventsSchema.default({})
  }).strict().default({})
}).strict().superRefine((config, context) => {
  if (config.rateLimit.maxDelaySec < config.rateLimit.minDelaySec) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["rateLimit", "maxDelaySec"], message: "must be at least minDelaySec" });
  }
});

export type Config = z.infer<typeof ConfigSchema>;

export function defaultConfig(): Config {
  return ConfigSchema.parse({});
}

export async function loadConfig(path = resolvePaths().config): Promise<Config> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const migrated = Object.hasOwn(raw, "extensionId");
    delete raw.extensionId;
    const config = ConfigSchema.parse(raw);
    if (migrated) await saveConfig(config, path);
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultConfig();
    throw new Error(`Unable to load config at ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function saveConfig(config: Config, path = resolvePaths().config): Promise<void> {
  const parsed = ConfigSchema.parse(config);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

export async function ensureToken(path = resolvePaths().config): Promise<string> {
  const config = await loadConfig(path);
  if (config.token) return config.token;
  const token = randomBytes(32).toString("hex");
  await saveConfig({ ...config, token }, path);
  return token;
}

export function redactConfig(config: Config): Record<string, unknown> {
  return {
    ...config,
    token: config.token ? "[redacted]" : "",
    discord: { ...config.discord, webhookUrl: config.discord.webhookUrl ? "[redacted]" : "" }
  };
}
