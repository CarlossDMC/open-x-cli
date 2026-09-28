import { describe, expect, it } from "vitest";
import { compareProfile, type DiagnosticSnapshot } from "../src/diagnostics.js";
import {
  acceptLanguageHeader,
  BrowserProfileError,
  buildLaunchOptions,
  defaultBrowserProfile,
  needsPageOverride,
  resolveBrowserProfile,
  userAgentMetadata,
  validateBrowserProfile
} from "../src/profile.js";

const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";

function snapshotFor(overrides: Partial<{ [K in keyof DiagnosticSnapshot]: Partial<DiagnosticSnapshot[K]> }> = {}): DiagnosticSnapshot {
  const base: DiagnosticSnapshot = {
    navigator: {
      webdriver: true,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.12 Safari/537.36",
      platform: "Linux x86_64",
      language: "pt-BR",
      languages: ["pt-BR"],
      plugins: ["PDF Viewer"],
      mimeTypes: 2,
      pdfViewerEnabled: true,
      hardwareConcurrency: 8,
      maxTouchPoints: 0,
      userAgentData: { brands: [{ brand: "Chromium", version: "153" }, { brand: "Not_A Brand", version: "8" }], mobile: false, platform: "Linux", fullVersion: "153.0.8010.12" }
    },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080, colorDepth: 24 },
    window: { innerWidth: 1365, innerHeight: 900, outerWidth: 1365, outerHeight: 900, devicePixelRatio: 1 },
    intl: { timeZone: "America/Sao_Paulo", locale: "pt-BR", timezoneOffsetMinutes: 180 },
    webgl: { available: true, vendor: "WebKit", renderer: "WebKit WebGL", unmaskedVendor: "Google Inc. (Google)", unmaskedRenderer: "ANGLE (SwiftShader)" },
    permissions: { notification: "default", query: { notifications: "prompt", geolocation: "prompt" } },
    worker: { userAgent: "", platform: "Linux x86_64", languages: ["pt-BR"], timeZone: "America/Sao_Paulo" },
    http: { "user-agent": "", "accept-language": "pt-BR" }
  };
  const merged = Object.fromEntries(Object.entries(base).map(([key, value]) => {
    const extra = overrides[key as keyof DiagnosticSnapshot];
    return [key, value && typeof value === "object" && extra ? { ...value, ...extra } : value];
  })) as unknown as DiagnosticSnapshot;
  if (merged.worker && !overrides.worker?.userAgent) merged.worker.userAgent = merged.navigator.userAgent;
  if (merged.http && !overrides.http?.["user-agent"]) merged.http["user-agent"] = merged.navigator.userAgent;
  return merged;
}

describe("browser profile", () => {
  it("keeps the historical launch defaults", () => {
    const profile = resolveBrowserProfile();
    expect(profile).toMatchObject({ name: "default", locale: "pt-BR", languages: ["pt-BR"], timezoneId: "America/Sao_Paulo", viewport: { width: 1365, height: 900 } });
    expect(needsPageOverride(profile)).toBe(false);
    expect(validateBrowserProfile(profile)).toEqual([]);
  });

  it("derives languages from an overridden locale and does not mutate the defaults", () => {
    const profile = resolveBrowserProfile({ locale: "en-US", timezoneId: "America/New_York" });
    expect(profile.languages).toEqual(["en-US"]);
    expect(profile.name).toBe("custom");
    profile.viewport.width = 1;
    expect(defaultBrowserProfile.viewport.width).toBe(1365);
    expect(resolveBrowserProfile().viewport.width).toBe(1365);
  });

  it("maps every profile field into a single launch configuration", () => {
    const profile = resolveBrowserProfile({
      userAgent: WINDOWS_UA,
      platform: "Win32",
      locale: "en-GB",
      languages: ["en-GB", "en"],
      timezoneId: "Europe/London",
      viewport: { width: 1280, height: 720 },
      screen: { width: 1600, height: 900 },
      deviceScaleFactor: 2,
      permissions: ["geolocation"],
      args: ["--disable-extensions"]
    });
    expect(buildLaunchOptions(profile, { headless: true })).toEqual({
      headless: true,
      args: ["--lang=en-GB", "--accept-lang=en-GB,en", "--disable-extensions"],
      locale: "en-GB",
      timezoneId: "Europe/London",
      viewport: { width: 1280, height: 720 },
      screen: { width: 1600, height: 900 },
      deviceScaleFactor: 2,
      permissions: ["geolocation"],
      userAgent: WINDOWS_UA,
      extraHTTPHeaders: { "Accept-Language": "en-GB,en;q=0.9" }
    });
    expect(needsPageOverride(profile)).toBe(true);
  });

  it("rejects internally contradictory profiles", () => {
    const attempt = (): unknown => resolveBrowserProfile({
      userAgent: WINDOWS_UA,
      platform: "MacIntel",
      locale: "en-US",
      languages: ["pt-BR", "en-US"],
      timezoneId: "Mars/Olympus_Mons",
      viewport: { width: 2000, height: 900 },
      args: ["--lang=fr-FR", "--user-agent=bot"]
    });
    expect(attempt).toThrow(BrowserProfileError);
    try { attempt(); } catch (error) {
      const properties = (error as BrowserProfileError).issues.map((issue) => issue.property);
      expect(properties).toEqual(expect.arrayContaining(["platform", "languages", "timezoneId", "viewport", "args"]));
      expect(properties.filter((property) => property === "args")).toHaveLength(2);
    }
  });

  it("warns when only one side of the User-Agent/platform pair is overridden", () => {
    const issues = validateBrowserProfile({ ...resolveBrowserProfile(), platform: "Win32" });
    expect(issues).toEqual([expect.objectContaining({ property: "platform", severity: "warning" })]);
  });

  it("builds client hints that agree with the User-Agent and platform", () => {
    expect(userAgentMetadata(WINDOWS_UA, "Win32")).toMatchObject({ platform: "Windows", fullVersion: "153.0.0.0", brands: [{ brand: "Chromium", version: "153" }, expect.anything()], mobile: false });
    expect(userAgentMetadata("curl/8", "Win32")).toBeUndefined();
    expect(acceptLanguageHeader(["pt-BR", "pt", "en"])).toBe("pt-BR,pt;q=0.9,en;q=0.8");
  });
});

describe("profile comparison report", () => {
  it("reports a consistent snapshot without inconsistencies", () => {
    const report = compareProfile(resolveBrowserProfile(), snapshotFor(), { browserVersion: "153.0.8010.12", headless: true });
    expect(report.consistent).toBe(true);
    expect(report.inconsistencies).toEqual([]);
    expect(report.schemaVersion).toBe(1);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    expect(report.checks.find((check) => check.id === "navigator.webdriver")).toMatchObject({ status: "info", actual: true });
  });

  it("flags every value that contradicts the configured profile", () => {
    const profile = resolveBrowserProfile({ userAgent: WINDOWS_UA, platform: "Win32", webgl: { vendor: "Expected Vendor" }, permissions: ["geolocation"] });
    const report = compareProfile(profile, snapshotFor({
      navigator: { language: "en-US", languages: ["en-US"] },
      intl: { timeZone: "UTC" },
      screen: { width: 1280, height: 720 },
      window: { innerWidth: 800, devicePixelRatio: 2 },
      http: { "accept-language": "en-US" }
    }), { browserVersion: "153.0.8010.12" });
    const errors = report.inconsistencies.filter((check) => check.severity === "error").map((check) => check.id);
    expect(report.consistent).toBe(false);
    expect(errors).toEqual(expect.arrayContaining([
      "navigator.userAgent", "navigator.platform", "navigator.language", "navigator.languages",
      "http.acceptLanguage", "intl.timeZone", "window.viewport", "screen.size", "window.devicePixelRatio", "webgl.vendor", "permissions.geolocation"
    ]));
    expect(report.summary.errors).toBe(errors.length);
  });

  it("reports contradictions between exposed values as warnings", () => {
    const report = compareProfile(resolveBrowserProfile(), snapshotFor({
      navigator: { platform: "Win32", plugins: [], pdfViewerEnabled: true, userAgentData: { brands: [], mobile: false, platform: "", fullVersion: null } },
      permissions: { notification: "denied", query: { notifications: "prompt" } },
      worker: { languages: ["en-US"] },
      window: { outerHeight: 1200 }
    }), { browserVersion: "140.0.0.0" });
    const warnings = report.inconsistencies.map((check) => [check.id, check.severity]);
    expect(report.consistent).toBe(true);
    expect(warnings).toEqual(expect.arrayContaining([
      ["userAgent.platform", "warning"], ["worker.platform", "warning"], ["navigator.plugins", "warning"], ["permissions.notificationConsistency", "warning"], ["worker.languages", "warning"],
      ["screen.geometry", "warning"], ["userAgent.engineVersion", "warning"], ["userAgentData.brands", "warning"], ["userAgentData.platform", "warning"]
    ]));
  });
});
