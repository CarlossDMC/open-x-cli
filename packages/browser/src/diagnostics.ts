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
  resolveLaunchProfile,
  userAgentPlatformFamily,
  validateBrowserProfile,
  type BrowserProfile
} from "./profile.js";

export interface UserAgentDataSnapshot {
  brands: { brand: string; version: string }[];
  mobile: boolean;
  platform: string;
  architecture?: string | null;
  bitness?: string | null;
  formFactors?: string[] | null;
  fullVersionList?: { brand: string; version: string }[] | null;
  model?: string | null;
  platformVersion?: string | null;
  fullVersion: string | null;
  wow64?: boolean | null;
}

export interface WorkerSnapshot {
  userAgent: string;
  platform: string;
  language?: string;
  languages: string[];
  timeZone: string;
  locale?: string;
  hardwareConcurrency?: number;
  userAgentData?: UserAgentDataSnapshot | null;
}

/** Client-hint and identity request headers echoed by the fixture server. */
export interface HttpSnapshot {
  "user-agent"?: string;
  "accept-language"?: string;
  "sec-ch-ua"?: string;
  "sec-ch-ua-mobile"?: string;
  "sec-ch-ua-platform"?: string;
  "sec-ch-ua-platform-version"?: string;
  "sec-ch-ua-arch"?: string;
  "sec-ch-ua-full-version-list"?: string;
}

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
    userAgentData: UserAgentDataSnapshot | null;
  };
  screen: { width: number; height: number; availWidth: number; availHeight: number; colorDepth: number };
  window: { innerWidth: number; innerHeight: number; outerWidth: number; outerHeight: number; devicePixelRatio: number };
  intl: { timeZone: string; locale: string; timezoneOffsetMinutes: number };
  webgl: { available: boolean; vendor: string | null; renderer: string | null; unmaskedVendor: string | null; unmaskedRenderer: string | null };
  permissions: { notification: string | null; query: Record<string, string> };
  worker: WorkerSnapshot | null;
  http: HttpSnapshot | null;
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
  schemaVersion: 2;
  generatedAt: string;
  /** The effective profile, after launch-time values such as the headed User-Agent were filled in. */
  profile: BrowserProfile;
  userAgentSource: "profile" | "native-headed" | null;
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
  userAgentSource?: "profile" | "native-headed" | null;
}

/** Serializes brands the way Chromium writes the Sec-CH-UA and Sec-CH-UA-Full-Version-List headers. */
export function clientHintBrands(brands: { brand: string; version: string }[]): string {
  return brands.map((entry) => `"${entry.brand}";v="${entry.version}"`).join(", ");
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

  const hints = nav.userAgentData;
  if (hints) {
    const headlessBrand = hints.brands.some((entry) => entry.brand === "HeadlessChrome");
    checks.push(headlessBrand === nav.userAgent.includes("HeadlessChrome/")
      ? { id: "userAgentData.headlessBrand", status: "pass", severity: "info", actual: hints.brands, message: "HeadlessChrome brand presence agrees with the User-Agent" }
      : { id: "userAgentData.headlessBrand", status: "mismatch", severity: "warning", actual: hints.brands, message: "navigator.userAgentData brands and the User-Agent disagree about HeadlessChrome" });
    if (hints.fullVersion && context.browserVersion) expect("userAgentData.fullVersion", context.browserVersion, hints.fullVersion, "warning", "navigator.userAgentData full version versus the running engine");
    const http = observed.http;
    if (http?.["sec-ch-ua"] !== undefined) {
      expect("http.secChUa", clientHintBrands(hints.brands), http["sec-ch-ua"], "warning", "Sec-CH-UA header versus navigator.userAgentData.brands");
      expect("http.secChUaPlatform", `"${hints.platform}"`, http["sec-ch-ua-platform"], "warning", "Sec-CH-UA-Platform header versus navigator.userAgentData.platform");
      expect("http.secChUaMobile", hints.mobile ? "?1" : "?0", http["sec-ch-ua-mobile"], "warning", "Sec-CH-UA-Mobile header versus navigator.userAgentData.mobile");
      if (http["sec-ch-ua-platform-version"] !== undefined && hints.platformVersion != null) expect("http.secChUaPlatformVersion", `"${hints.platformVersion}"`, http["sec-ch-ua-platform-version"], "warning", "Sec-CH-UA-Platform-Version header versus getHighEntropyValues");
      if (http["sec-ch-ua-arch"] !== undefined && hints.architecture != null) expect("http.secChUaArch", `"${hints.architecture}"`, http["sec-ch-ua-arch"], "warning", "Sec-CH-UA-Arch header versus getHighEntropyValues");
      if (http["sec-ch-ua-full-version-list"] !== undefined && hints.fullVersionList) expect("http.secChUaFullVersionList", clientHintBrands(hints.fullVersionList), http["sec-ch-ua-full-version-list"], "warning", "Sec-CH-UA-Full-Version-List header versus getHighEntropyValues");
    } else skip("http.secChUa", "client-hint request headers were not captured");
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
    if (observed.worker.language !== undefined) expect("worker.language", nav.language, observed.worker.language, "warning", "worker navigator.language versus the page");
    if (observed.worker.locale !== undefined) expect("worker.locale", observed.intl.locale, observed.worker.locale, "warning", "worker Intl locale versus the page");
    if (observed.worker.userAgentData !== undefined) expect("worker.userAgentData", nav.userAgentData, observed.worker.userAgentData, "warning", "worker navigator.userAgentData versus the page");
  } else skip("worker", "dedicated worker values were not captured");

  const inconsistencies = checks.filter((check) => check.status === "mismatch");
  const errors = inconsistencies.filter((check) => check.severity === "error").length;
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    profile,
    userAgentSource: context.userAgentSource ?? null,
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
      const echoed = Object.fromEntries(Object.entries(headers).filter(([name]) => name === "user-agent" || name === "accept-language" || name.startsWith("sec-ch-ua")));
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(echoed));
      return;
    }
    if (request.url === "/" || request.url === "/diagnostics.html") {
      // Opt in to the high-entropy hints so the /headers request carries them and they can be compared with the JS API.
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "accept-ch": "Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch, Sec-CH-UA-Full-Version-List"
      });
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
  const profile = await resolveLaunchProfile(options.profile);
  const userAgentSource = options.profile.userAgent !== undefined ? "profile" : "native-headed";
  const server = await startDiagnosticsServer();
  const userDataDir = await mkdtemp(join(tmpdir(), "open-x-diagnostics-"));
  try {
    const context = await launchProfileContext(userDataDir, profile, { headless });
    try {
      const page = await openProfilePage(context);
      // A reload lets the Accept-CH opt-in from the first response apply to the document request as well.
      await page.goto(server.url, { waitUntil: "load" });
      await page.reload({ waitUntil: "load" });
      const observed = await collectDiagnostics(page);
      return compareProfile(profile, observed, { browserVersion: await browserVersion(context, page), headless, userAgentSource });
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
}

export type BrowserMode = "headless" | "headed";

export interface ModeDifference {
  path: string;
  headed: unknown;
  headless: unknown;
  /** True when the difference comes from how Chromium draws a window and no supported API removes it. */
  inherent: boolean;
  reason: string;
}

export interface ModeComparison {
  compared: boolean;
  skippedReason?: string;
  fieldsCompared: number;
  /** Only values that still differ between headed and headless; identical fields are omitted. */
  differences: ModeDifference[];
  unexplained: number;
}

/** Differences that remain by construction, keyed by snapshot path prefix. */
export const INHERENT_MODE_DIFFERENCES: Record<string, string> = {
  "window.outerWidth": "Headed windows include the browser frame and toolbar; headless windows have no browser UI, so outer size equals the viewport. Playwright and Chromium offer no API to emulate outer size.",
  "window.outerHeight": "Headed windows include the browser frame and toolbar; headless windows have no browser UI, so outer size equals the viewport. Playwright and Chromium offer no API to emulate outer size.",
  webgl: "WebGL reports the GPU backend Chromium obtains in each mode. The profile compares it but never injects values, because neither Playwright nor Chromium supports overriding it."
};

function flatten(value: unknown, path: string, out: Map<string, unknown>): void {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flatten(child, path ? `${path}.${key}` : key, out);
  } else out.set(path, value);
}

function inherentReason(path: string): string | undefined {
  for (const [prefix, reason] of Object.entries(INHERENT_MODE_DIFFERENCES)) if (path === prefix || path.startsWith(`${prefix}.`)) return reason;
  return undefined;
}

export function compareModes(headed: DiagnosticSnapshot, headless: DiagnosticSnapshot): ModeComparison {
  const left = new Map<string, unknown>();
  const right = new Map<string, unknown>();
  flatten(headed, "", left);
  flatten(headless, "", right);
  const paths = [...new Set([...left.keys(), ...right.keys()])].sort();
  const differences: ModeDifference[] = [];
  for (const path of paths) {
    if (same(left.get(path), right.get(path))) continue;
    const reason = inherentReason(path);
    differences.push({ path, headed: left.get(path) ?? null, headless: right.get(path) ?? null, inherent: reason !== undefined, reason: reason ?? "Not explained by how Chromium is launched; the profile should make this value identical." });
  }
  return { compared: true, fieldsCompared: paths.length, differences, unexplained: differences.filter((entry) => !entry.inherent).length };
}

export interface DiagnoseReport {
  schemaVersion: 2;
  generatedAt: string;
  /** Every mode matches the profile and no unexplained headed/headless difference remains. */
  consistent: boolean;
  modes: Partial<Record<BrowserMode, ProfileReport>>;
  comparison: ModeComparison;
}

/** Headed Chromium needs a display server on Linux; elsewhere a desktop session is assumed. */
export function headedAvailable(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "linux") return true;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** Runs the fixture in each requested mode and reports what still differs between headed and headless. */
export async function runModeDiagnostics(options: { profile: BrowserProfile; modes?: BrowserMode[] }): Promise<DiagnoseReport> {
  const requested = options.modes ?? ["headless", "headed"];
  const modes: Partial<Record<BrowserMode, ProfileReport>> = {};
  let skippedReason: string | undefined;
  for (const mode of requested) {
    if (mode === "headed" && !headedAvailable()) { skippedReason = "headed Chromium needs a display (DISPLAY or WAYLAND_DISPLAY is not set)"; continue; }
    modes[mode] = await runProfileDiagnostics({ profile: options.profile, headless: mode === "headless" });
  }
  const comparison: ModeComparison = modes.headed && modes.headless
    ? compareModes(modes.headed.observed, modes.headless.observed)
    : { compared: false, skippedReason: skippedReason ?? "only one mode was requested", fieldsCompared: 0, differences: [], unexplained: 0 };
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    consistent: Object.values(modes).every((report) => report.consistent) && comparison.unexplained === 0,
    modes,
    comparison
  };
}
