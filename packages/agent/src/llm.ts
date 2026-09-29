import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";

/** Structured completion: the model receives all content in the prompt and answers with JSON matching the schema. */
export interface Llm {
  /** label names the pipeline step in usage records. */
  complete<T>(prompt: string, schema: z.ZodType<T>, jsonSchema: Record<string, unknown>, label?: string): Promise<T>;
}

/** What one `claude -p` call consumed, as reported by Claude Code. */
export interface LlmUsage {
  at: string;
  label: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Claude Code's list-price estimate; on a subscription this counts against plan limits instead of being billed. */
  costUsd: number;
  durationMs: number;
}

export interface ClaudeCliOptions {
  binary?: string;
  model?: string;
  /** Picks a model per pipeline step (the completion label); falls back to model. */
  modelFor?: (label: string) => string | undefined;
  timeoutMs?: number;
  cwd?: string;
  onUsage?: (usage: LlmUsage) => void | Promise<void>;
}

interface ClaudeJsonResult {
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  duration_ms?: number;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  modelUsage?: Record<string, unknown>;
}

function usageOf(parsed: ClaudeJsonResult, label: string): LlmUsage {
  const usage = parsed.usage ?? {};
  return {
    at: new Date().toISOString(),
    label,
    model: Object.keys(parsed.modelUsage ?? {})[0] ?? "",
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    costUsd: parsed.total_cost_usd ?? 0,
    durationMs: parsed.duration_ms ?? 0
  };
}

function defaultBinary(): string {
  const local = join(homedir(), ".local", "bin", "claude");
  return process.env.AUTOPOST_CLAUDE ?? (existsSync(local) ? local : "claude");
}

/**
 * Runs `claude -p` with no tools and no MCP servers: collectors already fetched the content, so the model only
 * classifies and writes. This keeps runs cheap and lets the pipeline decide what is read and published.
 */
export class ClaudeCliLlm implements Llm {
  constructor(private readonly options: ClaudeCliOptions = {}) {}

  complete<T>(prompt: string, schema: z.ZodType<T>, jsonSchema: Record<string, unknown>, label = "completion"): Promise<T> {
    const args = [
      "-p", prompt,
      "--output-format", "json",
      "--json-schema", JSON.stringify(jsonSchema),
      "--tools", "",
      "--strict-mcp-config",
      "--no-session-persistence"
    ];
    const model = this.options.modelFor?.(label) || this.options.model;
    if (model) args.push("--model", model);
    return new Promise<T>((resolve, reject) => {
      const child = execFile(this.options.binary ?? defaultBinary(), args, {
        cwd: this.options.cwd ?? homedir(),
        timeout: this.options.timeoutMs ?? 10 * 60_000,
        maxBuffer: 32 * 1024 * 1024
      }, (error, stdout, stderr) => {
        try {
          const parsed = JSON.parse(stdout) as ClaudeJsonResult;
          void Promise.resolve(this.options.onUsage?.(usageOf(parsed, label))).catch(() => undefined);
          if (parsed.is_error) throw new Error(parsed.result ?? "claude reported an error");
          resolve(schema.parse(parsed.structured_output ?? JSON.parse(parsed.result ?? "null")));
        } catch (cause) {
          const detail = error ? `${error.message} ${stderr}`.trim() : cause instanceof Error ? cause.message : String(cause);
          reject(new Error(`claude -p failed: ${detail.slice(0, 500)}`));
        }
      });
      // claude -p otherwise waits for piped input before starting.
      child.stdin?.end();
    });
  }
}

export interface UsageTotals {
  calls: number;
  /** Input including cache reads and writes, which is what a call actually processes. */
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export function summarizeUsage(usage: LlmUsage[]): { total: UsageTotals; byDay: Record<string, UsageTotals>; byLabel: Record<string, UsageTotals> } {
  const empty = (): UsageTotals => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  const add = (totals: UsageTotals, entry: LlmUsage): void => {
    totals.calls += 1;
    totals.inputTokens += entry.inputTokens + entry.cacheReadTokens + entry.cacheWriteTokens;
    totals.outputTokens += entry.outputTokens;
    totals.costUsd += entry.costUsd;
  };
  const total = empty();
  const byDay: Record<string, UsageTotals> = {};
  const byLabel: Record<string, UsageTotals> = {};
  for (const entry of usage) {
    add(total, entry);
    add(byDay[entry.at.slice(0, 10)] ??= empty(), entry);
    add(byLabel[entry.label] ??= empty(), entry);
  }
  return { total, byDay, byLabel };
}
