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

const Unit = z.number().min(0).max(1);

function weightsSumToOne<T extends Record<string, number>>(weights: T): boolean {
  return Math.abs(Object.values(weights).reduce((sum, value) => sum + value, 0) - 1) < 1e-6;
}

/** Every weight and threshold used by the agent's scoring lives here; scores are 0..1. */
const ScoringSchema = z.object({
  post: z.object({
    weights: z.object({ relevance: Unit.default(0.4), originality: Unit.default(0.35), quality: Unit.default(0.25) }).strict()
      .default({}).refine(weightsSumToOne, "post weights must sum to 1"),
    /** Subtracted, scaled by similarity, when a draft resembles a recent post or queued candidate. */
    duplicationPenalty: Unit.default(0.5),
    /** Similarity at or above which a draft is treated as a duplicate and skipped outright. */
    duplicateSimilarity: Unit.default(0.5),
    minRelevance: Unit.default(0.6),
    minOriginality: Unit.default(0.5),
    minScore: Unit.default(0.65)
  }).strict().default({}),
  reply: z.object({
    weights: z.object({ relevance: Unit.default(0.35), value: Unit.default(0.3), conversation: Unit.default(0.2), freshness: Unit.default(0.15) }).strict()
      .default({}).refine(weightsSumToOne, "reply weights must sum to 1"),
    minRelevance: Unit.default(0.5),
    minValue: Unit.default(0.5),
    minScore: Unit.default(0.7),
    /** Freshness halves every this many hours. */
    freshnessHalfLifeHours: z.number().positive().default(6),
    /** Added to the final score, scaled by the author's relationship score. */
    relationshipBoost: Unit.default(0.05)
  }).strict().default({})
}).strict();

const AgentSchema = z.object({
  /** The account's own handle, used to ignore its own posts. Learned from published posts when empty. */
  handle: z.string().regex(/^@?\w{1,15}$/).or(z.literal("")).default(""),
  topics: z.array(z.string().min(2)).min(1).default([
    "desenvolvimento de software", "AI agents", "SaaS", "startups", "databases", "ERP", "build in public", "indie hacking", "engenharia de software"
  ]),
  /** English search terms used by the trends and topic collectors. */
  searchTerms: z.array(z.string().min(2)).min(1).default([
    "AI agents", "LLM", "SaaS", "startup", "database", "Postgres", "ERP", "build in public", "indie hacker", "software engineering"
  ]),
  watchlist: z.array(z.string().regex(/^@?\w{1,15}$/)).default([]),
  /** Model that writes posts and reply suggestions; empty uses the Claude Code default. */
  model: z.string().default(""),
  /** Model that classifies collected posts, the largest and most frequent call; empty uses the Claude Code default. */
  classifyModel: z.string().default("claude-sonnet-5-5"),
  posts: z.object({
    enabled: z.boolean().default(true),
    /** When false, candidates wait in the editorial queue for `x posts publish`. */
    autoPublish: z.boolean().default(true),
    minIntervalMinutes: z.number().int().positive().default(120),
    maxPerDay: z.number().int().positive().default(6),
    candidateTtlHours: z.number().positive().default(12),
    maxItemsPerRun: z.number().int().positive().max(60).default(30)
  }).strict().default({}),
  replies: z.object({
    enabled: z.boolean().default(true),
    maxOpportunitiesPerRun: z.number().int().positive().max(10).default(3),
    maxItemsPerRun: z.number().int().positive().max(60).default(30),
    maxAgeHours: z.number().positive().default(24),
    minLikes: z.number().int().nonnegative().default(20)
  }).strict().default({}),
  scoring: ScoringSchema.default({})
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
  agent: AgentSchema.default({}),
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
export type AgentConfig = Config["agent"];
export type ScoringConfig = AgentConfig["scoring"];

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
