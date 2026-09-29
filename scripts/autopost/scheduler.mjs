#!/usr/bin/env node
// Runs autopost.mjs on the hour for the hours in AUTOPOST_HOURS (default "8-22/2": every two hours from 08:00 to 22:00)
// in AUTOPOST_TZ.
// Used inside Docker, where there is no systemd timer. AUTOPOST_DRY_RUN=1 generates without publishing.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Parses "1,4,7-23" or "8-22/2" (range with step) into a set of hours. */
export function parseHours(spec) {
  const hours = new Set();
  for (const part of spec.split(",").map((value) => value.trim()).filter(Boolean)) {
    const range = part.match(/^(\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/);
    if (!range) throw new Error(`Invalid hour spec "${part}"`);
    const start = Number(range[1]);
    const end = Number(range[2] ?? range[1]);
    const step = Number(range[3] ?? 1);
    if (start > 23 || end > 23 || end < start || step < 1) throw new Error(`Invalid hour range "${part}"`);
    for (let hour = start; hour <= end; hour += step) hours.add(hour);
  }
  if (hours.size === 0) throw new Error("No hours configured");
  return hours;
}

function localHour(date, timeZone) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(date));
}

/** The next full hour after `from` whose local hour is in `hours`. */
export function nextRun(from, hours, timeZone) {
  const candidate = new Date(from);
  candidate.setUTCMinutes(0, 0, 0);
  for (let step = 0; step < 48; step += 1) {
    candidate.setTime(candidate.getTime() + 60 * 60 * 1000);
    if (hours.has(localHour(candidate, timeZone))) return candidate;
  }
  throw new Error("No run found in the next 48 hours");
}

function runOnce(dryRun) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(HERE, "autopost.mjs"), ...(dryRun ? ["--dry-run"] : [])], { stdio: "inherit" });
    child.once("exit", (code) => resolve(code ?? 1));
    child.once("error", () => resolve(1));
  });
}

async function main() {
  const timeZone = process.env.AUTOPOST_TZ ?? "America/Sao_Paulo";
  const hours = parseHours(process.env.AUTOPOST_HOURS ?? "8-22/2");
  const dryRun = process.env.AUTOPOST_DRY_RUN === "1";
  let stopping = false;
  let wake;
  const stop = () => { stopping = true; wake?.(); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.stdout.write(`autopost scheduler: hours ${[...hours].sort((a, b) => a - b).join(",")} (${timeZone})${dryRun ? ", dry run" : ""}\n`);
  while (!stopping) {
    const next = nextRun(new Date(), hours, timeZone);
    process.stdout.write(`next run at ${next.toLocaleString("pt-BR", { timeZone })}\n`);
    await new Promise((resolve) => { wake = resolve; setTimeout(resolve, Math.max(0, next.getTime() - Date.now())); });
    if (stopping) break;
    const code = await runOnce(dryRun);
    process.stdout.write(`run finished with exit code ${code}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
