import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";

/** Structured completion: the model receives all content in the prompt and answers with JSON matching the schema. */
export interface Llm {
  complete<T>(prompt: string, schema: z.ZodType<T>, jsonSchema: Record<string, unknown>): Promise<T>;
}

export interface ClaudeCliOptions {
  binary?: string;
  model?: string;
  timeoutMs?: number;
  cwd?: string;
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

  complete<T>(prompt: string, schema: z.ZodType<T>, jsonSchema: Record<string, unknown>): Promise<T> {
    const args = [
      "-p", prompt,
      "--output-format", "json",
      "--json-schema", JSON.stringify(jsonSchema),
      "--tools", "",
      "--strict-mcp-config",
      "--no-session-persistence",
      ...(this.options.model ? ["--model", this.options.model] : [])
    ];
    return new Promise<T>((resolve, reject) => {
      const child = execFile(this.options.binary ?? defaultBinary(), args, {
        cwd: this.options.cwd ?? homedir(),
        timeout: this.options.timeoutMs ?? 10 * 60_000,
        maxBuffer: 32 * 1024 * 1024
      }, (error, stdout, stderr) => {
        try {
          const parsed = JSON.parse(stdout) as { is_error?: boolean; result?: string; structured_output?: unknown };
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
