#!/usr/bin/env node
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { resolvePaths } from "./paths.js";
import { DaemonServer } from "./server.js";

const paths = resolvePaths();
const config = await loadConfig(paths.config);
// OPEN_X_BIND_HOST lets a container listen on its private network; the default stays loopback-only.
const server = new DaemonServer(config, process.env.OPEN_X_BIND_HOST ? { host: process.env.OPEN_X_BIND_HOST } : {});

try {
  await server.start();
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  await writeFile(paths.pid, `${process.pid}\n`, { mode: 0o600 });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await server.stop();
  await unlink(paths.pid).catch(() => undefined);
  process.exit(0);
}

process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
process.on("uncaughtException", (error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  void stop();
});
process.on("unhandledRejection", (error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  void stop();
});
