import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import {
  chromeVersionFromUserAgent,
  launchProfileContext,
  navigatorPlatformFamily,
  openProfilePage,
  platformFamiliesAgree,
  userAgentPlatformFamily,
  validateBrowserProfile,
  type BrowserProfile
} from "./profile.js";

/** Values read by fixtures/diagnostics.html. */
export interface DiagnosticSnapshot {
  navigator: {
    webdriver: boolean;
    userAgent: string;
    platform: string;
    language: string;
    languages: string[];
    plugins: string[];
    mimeTypes: number;
    pdfViewerEnabled: boolean | null;
    hardwareConcurrency: number;
    maxTouchPoints: number;
    userAgentData: { brands: { brand: string; version: string }[]; mobile: boolean; platform: string; fullVersion: string | null } | null;
  };
  screen: { width: number; height: number; availWidth: number; availHeight: number; colorDepth: number };
  window: { innerWidth: number; innerHeight: number; outerWidth: number; outerHeight: number; devicePixelRatio: number };
  intl: { timeZone: string; locale: string; timezoneOffsetMinutes: number };
  webgl: { available: boolean; vendor: string | null; renderer: string | null; unmaskedVendor: string | null; unmaskedRenderer: string | null };
  permissions: { notification: string | null; query: Record<string, string> };
  worker: { userAgent: string; platform: string; languages: string[]; timeZone: string } | null;
  http: { "user-agent"?: string; "accept-language"?: string } | null;
}

export type CheckStatus = "pass" | "mismatch" | "info" | "skipped";

export interface ProfileCheck {
  id: string;
  status: CheckStatus;
  /** error: the browser contradicts the configured profile. warning: exposed values contradict each other. */
  severity: "error" | "warning" | "info";
  expected?: unknown;
  actual?: unknown;
  message: string;
}

export interface ProfileReport {
  schemaVersion: 1;
  generatedAt: string;
  profile: BrowserProfile;
  browser: { version: string | null; headless: boolean | null };
  consistent: boolean;
  summary: { checks: number; passed: number; errors: number; warnings: number };
  inconsistencies: ProfileCheck[];
  checks: ProfileCheck[];
  observed: DiagnosticSnapshot;
}

export interface CompareContext {
  browserVersion?: string | null;
  headless?: boolean | null;
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function languageTags(header: string): string[] {
  return header.split(",").map((part) => part.split(";")[0]?.trim() ?? "").filter(Boolean);
}

const PERMISSION_QUERY_NAMES: Record<string, string> = { notifications: "notifications", geolocation: "geolocation", camera: "camera", microphone: "microphone", "clipboard-read": "clipboard-read" };

/** Compares a snapshot with the profile that produced it. Pure, so it can be tested without a browser. */
export function compareProfile(profile: BrowserProfile, observed: DiagnosticSnapshot, context: CompareContext = {}): ProfileReport {
  const checks: ProfileCheck[] = [];
  const expect = (id: string, expected: unknown, actual: unknown, severity: "error" | "warning", subject: string): void => {
    const matches = same(expected, actual);
    checks.push({ id, status: matches ? "pass" : "mismatch", severity: matches ? "info" : severity, expected, actual, message: matches ? `${subject} matches` : `${subject} differs` });
  };
  const info = (id: string, actual: unknown, message: string): void => { checks.push({ id, status: "info", severity: "info", actual, message }); };
  const skip = (id: string, message: string): void => { checks.push({ id, status: "skipped", severity: "info", message }); };

  for (const issue of validateBrowserProfile(profile)) {
    checks.push({ id: `profile.${issue.property}`, status: "mismatch", severity: issue.severity, message: issue.message });
  }

  const nav = observed.navigator;
  if (profile.userAgent !== undefined) expect("navigator.userAgent", profile.userAgent, nav.userAgent, "error", "navigator.userAgent");
  else info("navigator.userAgent", nav.userAgent, nav.userAgent.includes("HeadlessChrome/") ? "native User-Agent kept; it contains the HeadlessChrome token" : "native User-Agent kept");

  if (observed.http?.["user-agent"] !== undefined) expect("http.userAgent", nav.userAgent, observed.http["user-agent"], "error", "User-Agent request header versus navigator.userAgent");
  else skip("http.userAgent", "request headers were not captured");

  const uaVersion = chromeVersionFromUserAgent(nav.userAgent);
  const engineMajor = context.browserVersion?.split(".")[0];
  if (uaVersion && engineMajor) expect("userAgent.engineVersion", engineMajor, uaVersion.major, "warning", "User-Agent Chrome major version versus the running engine");
  else skip("userAgent.engineVersion", "engine or User-Agent version unknown");

  const uaFamily = userAgentPlatformFamily(nav.userAgent);
  const platformFamily = navigatorPlatformFamily(nav.platform);
  checks.push(platformFamiliesAgree(uaFamily, platformFamily)
    ? { id: "userAgent.platform", status: "pass", severity: "info", expected: uaFamily, actual: platformFamily, message: "User-Agent operating system matches navigator.platform" }
    : { id: "userAgent.platform", status: "mismatch", severity: profile.userAgent !== undefined || profile.platform !== undefined ? "error" : "warning", expected: uaFamily, actual: platformFamily, message: "User-Agent operating system contradicts navigator.platform" });

  if (profile.platform !== undefined) expect("navigator.platform", profile.platform, nav.platform, "error", "navigator.platform");
  else info("navigator.platform", nav.platform, "native platform kept");

  if (nav.userAgentData === null) {
    skip("navigator.userAgentData", "navigator.userAgentData is not exposed");
  } else {
    const brandVersions = nav.userAgentData.brands.filter((entry) => !/Not.A.Brand/i.test(entry.brand)).map((entry) => entry.version);
    expect("userAgentData.brands", uaVersion ? [uaVersion.major] : [], [...new Set(brandVersions)], "warning", "navigator.userAgentData brand versions versus User-Agent");
    const hintFamily = navigatorPlatformFamily(nav.userAgentData.platform === "Windows" ? "Win32" : nav.userAgentData.platform === "macOS" ? "MacIntel" : nav.userAgentData.platform);
    checks.push(nav.userAgentData.platform !== "" && platformFamiliesAgree(uaFamily, hintFamily)
      ? { id: "userAgentData.platform", status: "pass", severity: "info", expected: uaFamily, actual: nav.userAgentData.platform, message: "navigator.userAgentData.platform matches the User-Agent" }
      : { id: "userAgentData.platform", status: "mismatch", severity: "warning", expected: uaFamily, actual: nav.userAgentData.platform, message: "navigator.userAgentData.platform contradicts the User-Agent" });
  }

  expect("navigator.language", profile.locale, nav.language, "error", "navigator.language");
  expect("navigator.languages", profile.languages, nav.languages, "error", "navigator.languages");
  expect("intl.locale", profile.locale, observed.intl.locale, "error", "Intl default locale");
  if (observed.http?.["accept-language"] !== undefined) expect("http.acceptLanguage", profile.languages, languageTags(observed.http["accept-language"]), "error", "Accept-Language request header");
  else skip("http.acceptLanguage", "request headers were not captured");

  expect("intl.timeZone", profile.timezoneId, observed.intl.timeZone, "error", "Intl time zone");

  expect("window.viewport", profile.viewport, { width: observed.window.innerWidth, height: observed.window.innerHeight }, "error", "window inner size");
  expect("screen.size", profile.screen, { width: observed.screen.width, height: observed.screen.height }, "error", "screen size");
  expect("window.devicePixelRatio", profile.deviceScaleFactor, observed.window.devicePixelRatio, "error", "devicePixelRatio");
  const fits = observed.screen.availWidth <= observed.screen.width && observed.screen.availHeight <= observed.screen.height
    && observed.window.outerWidth <= observed.screen.width && observed.window.outerHeight <= observed.screen.height;
  checks.push({
    id: "screen.geometry",
    status: fits ? "pass" : "mismatch",
    severity: fits ? "info" : "warning",
    actual: { screen: [observed.screen.width, observed.screen.height], avail: [observed.screen.availWidth, observed.screen.availHeight], outer: [observed.window.outerWidth, observed.window.outerHeight] },
    message: fits ? "available area and window fit inside the screen" : "available area or window is larger than the screen"
  });

  const webgl = observed.webgl;
  for (const field of ["vendor", "renderer"] as const) {
    const expected = profile.webgl?.[field];
    const actual = field === "vendor" ? webgl.unmaskedVendor ?? webgl.vendor : webgl.unmaskedRenderer ?? webgl.renderer;
    if (expected !== undefined) {
      if (!webgl.available) checks.push({ id: `webgl.${field}`, status: "mismatch", severity: "error", expected, actual: null, message: "WebGL is unavailable" });
      else expect(`webgl.${field}`, expected, actual, "error", `WebGL ${field}`);
    } else info(`webgl.${field}`, actual, webgl.available ? `no expected WebGL ${field} configured` : "WebGL is unavailable");
  }

  info("navigator.webdriver", nav.webdriver, nav.webdriver ? "navigator.webdriver reports automation" : "navigator.webdriver is false");

  const pluginsConsistent = nav.pdfViewerEnabled === null || nav.pdfViewerEnabled === (nav.plugins.length > 0);
  checks.push({
    id: "navigator.plugins",
    status: pluginsConsistent ? "pass" : "mismatch",
    severity: pluginsConsistent ? "info" : "warning",
    expected: { pdfViewerEnabled: nav.pdfViewerEnabled },
    actual: { plugins: nav.plugins.length, mimeTypes: nav.mimeTypes },
    message: pluginsConsistent ? "plugin list agrees with navigator.pdfViewerEnabled" : "plugin list contradicts navigator.pdfViewerEnabled"
  });

  for (const permission of profile.permissions) {
    const queryName = PERMISSION_QUERY_NAMES[permission];
    if (queryName && observed.permissions.query[queryName] !== undefined) expect(`permissions.${permission}`, "granted", observed.permissions.query[queryName], "error", `${permission} permission`);
    else skip(`permissions.${permission}`, `${permission} cannot be queried by the fixture`);
  }
  const notificationQuery = observed.permissions.query.notifications;
  if (observed.permissions.notification !== null && notificationQuery !== undefined && notificationQuery !== "unsupported") {
    const asQueryState = observed.permissions.notification === "default" ? "prompt" : observed.permissions.notification;
    expect("permissions.notificationConsistency", notificationQuery, asQueryState, "warning", "Notification.permission versus permissions.query(notifications)");
  } else skip("permissions.notificationConsistency", "notification permission is not exposed");

  if (observed.worker) {
    expect("worker.userAgent", nav.userAgent, observed.worker.userAgent, "warning", "worker navigator.userAgent versus the page");
    expect("worker.platform", nav.platform, observed.worker.platform, "warning", "worker navigator.platform versus the page");
    expect("worker.languages", nav.languages, observed.worker.languages, "warning", "worker navigator.languages versus the page");
    expect("worker.timeZone", observed.intl.timeZone, observed.worker.timeZone, "warning", "worker time zone versus the page");
  } else skip("worker", "dedicated worker values were not captured");

  const inconsistencies = checks.filter((check) => check.status === "mismatch");
  const errors = inconsistencies.filter((check) => check.severity === "error").length;
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    profile,
    browser: { version: context.browserVersion ?? null, headless: context.headless ?? null },
    consistent: errors === 0,
    summary: { checks: checks.length, passed: checks.filter((check) => check.status === "pass").length, errors, warnings: inconsistencies.length - errors },
    inconsistencies,
    checks,
    observed
  };
}

export const diagnosticsFixturePath = new URL("../fixtures/diagnostics.html", import.meta.url);

export interface DiagnosticsServer {
  url: string;
  close(): Promise<void>;
}

/** Serves the diagnostics fixture on 127.0.0.1 and echoes each request's headers at /headers. */
export async function startDiagnosticsServer(): Promise<DiagnosticsServer> {
  const html = await readFile(diagnosticsFixturePath, "utf8");
  const server: Server = createServer((request, response) => {
    if (request.url === "/headers") {
      const headers: IncomingHttpHeaders = request.headers;
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ "user-agent": headers["user-agent"], "accept-language": headers["accept-language"] }));
      return;
    }
    if (request.url === "/" || request.url === "/diagnostics.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(html);
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: async () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); })
  };
}

export async function collectDiagnostics(page: Page): Promise<DiagnosticSnapshot> {
  await page.waitForFunction(() => typeof (window as unknown as { openXCollectDiagnostics?: unknown }).openXCollectDiagnostics === "function");
  return page.evaluate(() => (window as unknown as { openXCollectDiagnostics: () => Promise<DiagnosticSnapshot> }).openXCollectDiagnostics());
}

export async function browserVersion(context: BrowserContext, page: Page): Promise<string | null> {
  try {
    const session = await context.newCDPSession(page);
    const { product } = await session.send("Browser.getVersion");
    await session.detach();
    return product.split("/")[1] ?? null;
  } catch {
    return null;
  }
}

export interface DiagnoseOptions {
  profile: BrowserProfile;
  headless?: boolean;
}

/**
 * Launches Chromium through the same path as the daemon, in a throwaway user data directory,
 * loads the local fixture and reports every contradiction with the profile.
 */
export async function runProfileDiagnostics(options: DiagnoseOptions): Promise<ProfileReport> {
  const headless = options.headless ?? true;
  const server = await startDiagnosticsServer();
  const userDataDir = await mkdtemp(join(tmpdir(), "open-x-diagnostics-"));
  try {
    const context = await launchProfileContext(userDataDir, options.profile, { headless });
    try {
      const page = await openProfilePage(context);
      await page.goto(server.url, { waitUntil: "load" });
      const observed = await collectDiagnostics(page);
      return compareProfile(options.profile, observed, { browserVersion: await browserVersion(context, page), headless });
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
}
