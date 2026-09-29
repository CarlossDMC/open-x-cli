#!/usr/bin/env node
// Scheduled entry point (systemd timer, Docker scheduler). Runs one social presence agent cycle:
// collect sources → score → editorial queue → publish when due, and find reply opportunities for manual approval.
//
//   node scripts/autopost/autopost.mjs            publish from the queue when due
//   node scripts/autopost/autopost.mjs --dry-run  score and queue, never publish
//
// Environment: AUTOPOST_MODEL (model for claude -p), AUTOPOST_CLAUDE (claude binary).
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "packages", "cli", "dist", "bin.js");
const args = [CLI, "agent", "run", ...(process.argv.includes("--dry-run") ? ["--dry-run"] : [])];
const child = spawn(process.execPath, args, { stdio: ["ignore", "inherit", "inherit"] });
child.once("exit", (code) => { process.exitCode = code ?? 1; });
child.once("error", (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
