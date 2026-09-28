import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureToken, loadConfig, redactConfig } from "../src/config.js";

describe("configuration", () => {
  it("creates an internal token atomically while preserving config", async () => {
    const directory = await mkdtemp(join(tmpdir(), "open-x-config-"));
    const path = join(directory, "nested", "config.json");
    const token = await ensureToken(path);
    const config = await loadConfig(path);
    expect(token).toHaveLength(64);
    expect(config.token).toBe(token);
    expect(config.personality.systemPrompt).toBe("");
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ port: 7457 });
    expect(redactConfig(config)).toMatchObject({ token: "[redacted]" });
  });

  it("validates browser profile overrides", async () => {
    const directory = await mkdtemp(join(tmpdir(), "open-x-config-"));
    const path = join(directory, "config.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, JSON.stringify({ browser: { profile: { locale: "en-US", viewport: { width: 1280, height: 720 }, args: ["--disable-extensions"] } } }));
    expect((await loadConfig(path)).browser).toEqual({ headless: true, profile: { locale: "en-US", viewport: { width: 1280, height: 720 }, args: ["--disable-extensions"] } });
    expect((await loadConfig(join(directory, "missing.json"))).browser.profile).toEqual({});
    await writeFile(path, JSON.stringify({ browser: { profile: { viewport: { width: -1, height: 720 } } } }));
    await expect(loadConfig(path)).rejects.toThrow("Unable to load config");
    await writeFile(path, JSON.stringify({ browser: { profile: { stealth: true } } }));
    await expect(loadConfig(path)).rejects.toThrow("Unable to load config");
  });

  it("rejects malformed existing config", async () => {
    const directory = await mkdtemp(join(tmpdir(), "open-x-config-"));
    const path = join(directory, "config.json");
    await import("node:fs/promises").then(({ writeFile }) => writeFile(path, "nope"));
    await expect(loadConfig(path)).rejects.toThrow("Unable to load config");
  });
});
