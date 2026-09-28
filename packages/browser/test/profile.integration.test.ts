import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectDiagnostics, headedAvailable, runModeDiagnostics, runProfileDiagnostics, startDiagnosticsServer, type ProfileReport } from "../src/diagnostics.js";
import { launchProfileContext, openProfilePage, profilePageReady, resolveBrowserProfile } from "../src/profile.js";

// Everything here runs against the repository's own fixture on 127.0.0.1; no external site is contacted.

function check(report: ProfileReport, id: string): unknown {
  return report.checks.find((entry) => entry.id === id)?.status;
}

describe("browser profile against the local diagnostics fixture", () => {
  it("applies the default profile without contradictions", async () => {
    const report = await runProfileDiagnostics({ profile: resolveBrowserProfile() });
    expect(report.inconsistencies.filter((entry) => entry.severity === "error")).toEqual([]);
    expect(report.consistent).toBe(true);
    for (const id of ["navigator.language", "navigator.languages", "http.acceptLanguage", "intl.timeZone", "window.viewport", "screen.size", "window.devicePixelRatio", "worker.languages", "worker.timeZone"]) {
      expect([id, check(report, id)]).toEqual([id, "pass"]);
    }
    expect(report.observed.navigator.webdriver).toBe(true);
    // The headless session reports the headed User-Agent, client hints and PDF viewer.
    expect(report.userAgentSource).toBe("native-headed");
    expect(report.observed.navigator.userAgent).not.toContain("HeadlessChrome");
    expect(report.observed.navigator.userAgentData?.brands.map((entry) => entry.brand)).not.toContain("HeadlessChrome");
    expect(report.observed.http?.["sec-ch-ua"]).not.toContain("HeadlessChrome");
    expect(report.observed.navigator.pdfViewerEnabled).toBe(true);
    for (const id of ["http.secChUa", "http.secChUaPlatform", "http.secChUaFullVersionList", "userAgentData.headlessBrand", "worker.userAgentData"]) {
      expect([id, check(report, id)]).toEqual([id, "pass"]);
    }
  }, 60_000);

  it("applies a fully customised profile consistently across page, HTTP and workers", async () => {
    const probe = await runProfileDiagnostics({ profile: resolveBrowserProfile() });
    const engine = probe.browser.version ?? "153.0.0.0";
    const userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${engine} Safari/537.36`;
    const profile = resolveBrowserProfile({
      name: "windows-en-gb",
      userAgent,
      platform: "Win32",
      locale: "en-GB",
      languages: ["en-GB", "en"],
      timezoneId: "Europe/London",
      viewport: { width: 1280, height: 720 },
      screen: { width: 1600, height: 900 },
      deviceScaleFactor: 2,
      permissions: ["geolocation"],
      webgl: { vendor: probe.observed.webgl.unmaskedVendor ?? undefined }
    });
    const report = await runProfileDiagnostics({ profile });
    expect(report.inconsistencies.filter((entry) => entry.severity === "error")).toEqual([]);
    // Page-level platform emulation does not reach dedicated workers; the report must say so rather than hide it.
    expect(report.inconsistencies.map((entry) => [entry.id, entry.severity, entry.actual])).toEqual([["worker.platform", "warning", probe.observed.navigator.platform]]);
    expect(report.observed.navigator).toMatchObject({ userAgent, platform: "Win32", language: "en-GB", languages: ["en-GB", "en"] });
    expect(report.observed.navigator.userAgentData).toMatchObject({ platform: "Windows" });
    expect(report.observed.http).toMatchObject({ "user-agent": userAgent, "accept-language": "en-GB,en;q=0.9", "sec-ch-ua-platform": '"Windows"', "sec-ch-ua-platform-version": '"10.0"' });
    expect(report.observed.worker?.userAgentData).toEqual(report.observed.navigator.userAgentData);
    expect(report.observed.intl.timeZone).toBe("Europe/London");
    expect(report.observed.screen).toMatchObject({ width: 1600, height: 900 });
    expect(report.observed.window).toMatchObject({ innerWidth: 1280, innerHeight: 720, devicePixelRatio: 2 });
    for (const id of ["userAgent.platform", "userAgentData.platform", "userAgentData.brands", "userAgent.engineVersion", "permissions.geolocation", "webgl.vendor", "worker.languages"]) {
      expect([id, check(report, id)]).toEqual([id, "pass"]);
    }
  }, 90_000);

  it("reports a contradiction when Chromium does not expose the expected WebGL renderer", async () => {
    const report = await runProfileDiagnostics({ profile: resolveBrowserProfile({ webgl: { renderer: "Expected GPU that is not present" } }) });
    expect(report.consistent).toBe(false);
    expect(report.inconsistencies).toEqual([expect.objectContaining({ id: "webgl.renderer", severity: "error", expected: "Expected GPU that is not present" })]);
  }, 60_000);

  it("applies the profile to pages opened after launch", async () => {
    const server = await startDiagnosticsServer();
    const userDataDir = await mkdtemp(join(tmpdir(), "open-x-profile-"));
    const profile = resolveBrowserProfile({ locale: "de-DE", languages: ["de-DE", "de"], platform: "Linux x86_64", timezoneId: "Europe/Berlin" });
    const context = await launchProfileContext(userDataDir, profile, { headless: true });
    try {
      await openProfilePage(context);
      const second = await context.newPage();
      await profilePageReady(second);
      await second.goto(server.url);
      const observed = await collectDiagnostics(second);
      expect(observed.navigator.languages).toEqual(["de-DE", "de"]);
      expect(observed.intl.timeZone).toBe("Europe/Berlin");
    } finally {
      await context.close();
      await server.close();
      await rm(userDataDir, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(!headedAvailable())("leaves only inherent differences between headed and headless", async () => {
    const report = await runModeDiagnostics({ profile: resolveBrowserProfile() });
    expect(report.comparison.compared).toBe(true);
    expect(report.comparison.differences.filter((entry) => !entry.inherent)).toEqual([]);
    expect(report.comparison.differences.map((entry) => entry.path)).toEqual(expect.arrayContaining(["window.outerWidth", "window.outerHeight"]));
    expect(report.consistent).toBe(true);
  }, 120_000);

  it.skipIf(!headedAvailable())("detects the differences the headless shell would reintroduce", async () => {
    const report = await runModeDiagnostics({ profile: resolveBrowserProfile({ headlessMode: "shell" }) });
    const unexplained = report.comparison.differences.filter((entry) => !entry.inherent).map((entry) => entry.path);
    expect(unexplained).toEqual(expect.arrayContaining(["navigator.plugins", "navigator.pdfViewerEnabled", "navigator.userAgentData.brands", "http.sec-ch-ua", "worker.userAgentData.brands"]));
    expect(report.consistent).toBe(false);
  }, 120_000);
});
