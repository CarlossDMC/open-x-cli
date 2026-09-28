import { openSync } from "node:fs";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { ensureToken, loadConfig, resolvePaths } from "@open-x/daemon";
import { DaemonClient } from "./client.js";

function running(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function readPid(): Promise<number | undefined> {
  try {
    const value = Number.parseInt(await readFile(resolvePaths().pid, "utf8"), 10);
    return Number.isSafeInteger(value) && value > 1 ? value : undefined;
  } catch { return undefined; }
}

export async function startDaemon(): Promise<string> {
  const paths = resolvePaths();
  const existing = await readPid();
  if (existing !== undefined && running(existing)) return `Daemon is already running (PID ${existing})`;
  if (existing !== undefined) await unlink(paths.pid).catch(() => undefined);
  await ensureToken();
  const config = await loadConfig();
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  const log = openSync(paths.log, "a", 0o600);
  const executable = fileURLToPath(new URL("../../daemon/dist/bin.js", import.meta.url));
  const child = spawn(process.execPath, [executable], { detached: true, stdio: ["ignore", log, log] });
  child.unref();
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    try {
      await new DaemonClient({ port: config.port, token: config.token, timeoutMs: 15_000 }).command({ type: "status" });
      return `Daemon started (PID ${child.pid ?? "unknown"})`;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (child.pid !== undefined && running(child.pid)) process.kill(child.pid, "SIGTERM");
  throw new Error(`Daemon did not become ready within 75 seconds. See ${paths.log}`);
}

export async function stopDaemon(): Promise<string> {
  const paths = resolvePaths();
  const pid = await readPid();
  if (pid === undefined || !running(pid)) {
    await unlink(paths.pid).catch(() => undefined);
    return "Daemon is not running";
  }
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 5_000;
  while (running(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  if (running(pid)) throw new Error(`Daemon PID ${pid} did not stop within five seconds`);
  await unlink(paths.pid).catch(() => undefined);
  return "Daemon stopped";
}
