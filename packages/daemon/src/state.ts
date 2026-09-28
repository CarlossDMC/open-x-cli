import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { resolvePaths } from "./paths.js";

export const StateSchema = z.object({
  lastNotificationId: z.string().optional(),
  deliveredNotificationIds: z.array(z.string()).max(1000).default([])
}).strict();
export type State = z.infer<typeof StateSchema>;

export async function loadState(path = resolvePaths().state): Promise<State> {
  try {
    return StateSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return StateSchema.parse({});
    throw new Error(`Unable to load state at ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function saveState(state: State, path = resolvePaths().state): Promise<void> {
  const value = StateSchema.parse(state);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}
