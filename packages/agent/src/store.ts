import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolvePaths } from "@open-x/daemon";
import type { LlmUsage } from "./llm.js";
import type { AuthorMemory, Decision, PostCandidate, ReplyOpportunity } from "./types.js";

const LIMITS = { posts: 500, replies: 1000, seen: 5000 };

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw new Error(`Unable to read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Same atomic write the daemon uses for its state file. */
async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

export function agentDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return join(resolvePaths(environment).directory, "agent");
}

/** JSON files under ~/.config/open-x/agent; the volume is small enough that no database is needed. */
export class AgentStore {
  constructor(readonly directory = agentDirectory()) {}

  private path(name: string): string {
    return join(this.directory, name);
  }

  loadPosts(): Promise<PostCandidate[]> { return readJson(this.path("posts.json"), []); }
  savePosts(posts: PostCandidate[]): Promise<void> { return writeJson(this.path("posts.json"), posts.slice(-LIMITS.posts)); }

  loadReplies(): Promise<ReplyOpportunity[]> { return readJson(this.path("replies.json"), []); }
  saveReplies(replies: ReplyOpportunity[]): Promise<void> { return writeJson(this.path("replies.json"), replies.slice(-LIMITS.replies)); }

  loadAuthors(): Promise<Record<string, AuthorMemory>> { return readJson(this.path("authors.json"), {}); }
  saveAuthors(authors: Record<string, AuthorMemory>): Promise<void> { return writeJson(this.path("authors.json"), authors); }

  /** Tweet ids already scored per flow, so a post is evaluated once instead of every run. */
  async loadSeen(): Promise<{ posts: string[]; replies: string[] }> {
    return readJson(this.path("seen.json"), { posts: [], replies: [] });
  }
  saveSeen(seen: { posts: string[]; replies: string[] }): Promise<void> {
    return writeJson(this.path("seen.json"), { posts: seen.posts.slice(-LIMITS.seen), replies: seen.replies.slice(-LIMITS.seen) });
  }

  async appendDecision(decision: Decision): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await appendFile(this.path("decisions.jsonl"), `${JSON.stringify(decision)}\n`, { mode: 0o600 });
  }

  async appendUsage(usage: LlmUsage): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await appendFile(this.path("usage.jsonl"), `${JSON.stringify(usage)}\n`, { mode: 0o600 });
  }

  async loadUsage(): Promise<LlmUsage[]> {
    try {
      return (await readFile(this.path("usage.jsonl"), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as LlmUsage);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async loadDecisions(limit = 50): Promise<Decision[]> {
    try {
      const lines = (await readFile(this.path("decisions.jsonl"), "utf8")).split("\n").filter(Boolean);
      return lines.slice(-limit).map((line) => JSON.parse(line) as Decision);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
}
