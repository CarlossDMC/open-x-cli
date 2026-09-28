import { chromium, type BrowserContext, type BrowserContextOptions, type CDPSession, type LaunchOptions, type Page } from "playwright";

export interface Size {
  width: number;
  height: number;
}

/** A complete description of how Chromium should present itself. Every launch in the project is built from one. */
export interface BrowserProfile {
  name: string;
  /** Full User-Agent string. When omitted, Chromium's native User-Agent is kept. */
  userAgent?: string;
  /** Value exposed as navigator.platform, e.g. "Win32", "MacIntel", "Linux x86_64". Native when omitted. */
  platform?: string;
  locale: string;
  /** navigator.languages and Accept-Language, most preferred first. The first entry must equal locale. */
  languages: string[];
  timezoneId: string;
  viewport: Size;
  screen: Size;
  deviceScaleFactor: number;
  /** Expected WebGL values. They are only compared by diagnostics and are never injected into pages. */
  webgl?: { vendor?: string | undefined; renderer?: string | undefined };
  /** Permissions granted to every origin in the context. */
  permissions: string[];
  /** Extra Chromium command-line switches. */
  args: string[];
}

export type BrowserProfileOverrides = {
  [K in keyof BrowserProfile]?: BrowserProfile[K] | undefined;
};

export interface ProfileIssue {
  property: string;
  severity: "error" | "warning";
  message: string;
}

export class BrowserProfileError extends Error {
  constructor(public readonly issues: ProfileIssue[]) {
    super(`Invalid browser profile: ${issues.map((issue) => `${issue.property}: ${issue.message}`).join("; ")}`);
  }
}

export const defaultBrowserProfile: Readonly<BrowserProfile> = Object.freeze({
  name: "default",
  locale: "pt-BR",
  languages: ["pt-BR"],
  timezoneId: "America/Sao_Paulo",
  viewport: { width: 1365, height: 900 },
  screen: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  permissions: [],
  args: []
});

/** Switches owned by profile fields; setting them through args would contradict the profile. */
const RESERVED_ARGS: Record<string, string> = {
  "--lang": "locale",
  "--accept-lang": "languages",
  "--user-agent": "userAgent",
  "--window-size": "viewport",
  "--force-device-scale-factor": "deviceScaleFactor",
  "--headless": "headless option"
};

export type PlatformFamily = "windows" | "mac" | "linux" | "android" | "chromeos" | "ios" | "unknown";

export function userAgentPlatformFamily(userAgent: string): PlatformFamily {
  if (/iPhone|iPad|iPod/.test(userAgent)) return "ios";
  if (/Android/.test(userAgent)) return "android";
  if (/CrOS/.test(userAgent)) return "chromeos";
  if (/Windows/.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "mac";
  if (/Linux|X11/.test(userAgent)) return "linux";
  return "unknown";
}

export function navigatorPlatformFamily(platform: string): PlatformFamily {
  if (/^Win/.test(platform)) return "windows";
  if (/^Mac/.test(platform)) return "mac";
  if (/^(iPhone|iPad|iPod)/.test(platform)) return "ios";
  if (/Linux|Android/.test(platform)) return "linux";
  if (/CrOS/.test(platform)) return "chromeos";
  return "unknown";
}

/** Android devices report a Linux navigator.platform and Chrome OS reports an X11/Linux one. */
export function platformFamiliesAgree(fromUserAgent: PlatformFamily, fromPlatform: PlatformFamily): boolean {
  if (fromUserAgent === "unknown" || fromPlatform === "unknown") return true;
  if (fromPlatform === "linux") return ["linux", "android", "chromeos"].includes(fromUserAgent);
  return fromUserAgent === fromPlatform;
}

export function chromeVersionFromUserAgent(userAgent: string): { major: string; full: string } | undefined {
  const match = userAgent.match(/(?:Headless)?Chrome\/((\d+)[\d.]*)/);
  return match?.[1] && match[2] ? { major: match[2], full: match[1] } : undefined;
}

function isValidTimeZone(timeZone: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone }); return true; } catch { return false; }
}

function isValidLanguageTag(tag: string): boolean {
  try { return Intl.getCanonicalLocales(tag).length === 1; } catch { return false; }
}

function isPositiveSize(size: Size): boolean {
  return Number.isInteger(size.width) && Number.isInteger(size.height) && size.width > 0 && size.height > 0;
}

/** Finds contradictions inside the profile itself, before any browser is launched. */
export function validateBrowserProfile(profile: BrowserProfile): ProfileIssue[] {
  const issues: ProfileIssue[] = [];
  const error = (property: string, message: string): void => { issues.push({ property, severity: "error", message }); };
  const warning = (property: string, message: string): void => { issues.push({ property, severity: "warning", message }); };

  if (!isValidLanguageTag(profile.locale)) error("locale", `"${profile.locale}" is not a valid BCP 47 language tag`);
  if (profile.languages.length === 0) error("languages", "must contain at least one language");
  for (const language of profile.languages) if (!isValidLanguageTag(language)) error("languages", `"${language}" is not a valid BCP 47 language tag`);
  if (profile.languages[0] !== undefined && profile.languages[0] !== profile.locale) {
    error("languages", `first language "${profile.languages[0]}" must match locale "${profile.locale}"`);
  }
  if (new Set(profile.languages).size !== profile.languages.length) warning("languages", "contains duplicate entries");
  if (!isValidTimeZone(profile.timezoneId)) error("timezoneId", `"${profile.timezoneId}" is not a valid IANA time zone`);
  if (!isPositiveSize(profile.viewport)) error("viewport", "width and height must be positive integers");
  if (!isPositiveSize(profile.screen)) error("screen", "width and height must be positive integers");
  if (profile.viewport.width > profile.screen.width || profile.viewport.height > profile.screen.height) {
    error("viewport", `viewport ${profile.viewport.width}x${profile.viewport.height} does not fit inside screen ${profile.screen.width}x${profile.screen.height}`);
  }
  if (!(profile.deviceScaleFactor > 0 && profile.deviceScaleFactor <= 5)) error("deviceScaleFactor", "must be greater than 0 and at most 5");

  if (profile.userAgent !== undefined) {
    if (!profile.userAgent.trim()) error("userAgent", "cannot be empty");
    if (!chromeVersionFromUserAgent(profile.userAgent)) warning("userAgent", "does not identify a Chrome/Chromium version while the engine is Chromium");
    if (profile.platform !== undefined) {
      const fromUserAgent = userAgentPlatformFamily(profile.userAgent);
      const fromPlatform = navigatorPlatformFamily(profile.platform);
      if (!platformFamiliesAgree(fromUserAgent, fromPlatform)) {
        error("platform", `"${profile.platform}" (${fromPlatform}) contradicts the User-Agent operating system (${fromUserAgent})`);
      }
    }
  } else if (profile.platform !== undefined) {
    warning("platform", "is overridden while the native User-Agent is kept; they may name different operating systems");
  }

  for (const arg of profile.args) {
    const name = arg.split("=")[0] ?? arg;
    const owner = RESERVED_ARGS[name];
    if (owner) error("args", `${name} conflicts with the profile's ${owner}; configure that field instead`);
  }
  return issues;
}

/** Merges overrides into the default profile and rejects internally contradictory results. */
export function resolveBrowserProfile(overrides: BrowserProfileOverrides = {}): BrowserProfile {
  const defined = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)) as Partial<BrowserProfile>;
  const locale = defined.locale ?? defaultBrowserProfile.locale;
  const profile: BrowserProfile = {
    ...structuredClone(defaultBrowserProfile),
    ...structuredClone(defined),
    name: defined.name ?? (Object.keys(defined).length > 0 ? "custom" : defaultBrowserProfile.name),
    locale,
    languages: defined.languages ? [...defined.languages] : [locale]
  };
  const errors = validateBrowserProfile(profile).filter((issue) => issue.severity === "error");
  if (errors.length > 0) throw new BrowserProfileError(errors);
  return profile;
}

export function acceptLanguageHeader(languages: string[]): string {
  return languages.map((language, index) => index === 0 ? language : `${language};q=${Math.max(0.1, 1 - index * 0.1).toFixed(1)}`).join(",");
}

export function buildLaunchArgs(profile: BrowserProfile): string[] {
  // --accept-lang reaches dedicated workers, which the context locale and page-level override do not.
  return [`--lang=${profile.locale}`, `--accept-lang=${profile.languages.join(",")}`, ...profile.args];
}

export function buildContextOptions(profile: BrowserProfile): BrowserContextOptions {
  return {
    locale: profile.locale,
    timezoneId: profile.timezoneId,
    viewport: { ...profile.viewport },
    screen: { ...profile.screen },
    deviceScaleFactor: profile.deviceScaleFactor,
    permissions: [...profile.permissions],
    ...(profile.userAgent !== undefined ? { userAgent: profile.userAgent } : {}),
    ...(profile.languages.length > 1 ? { extraHTTPHeaders: { "Accept-Language": acceptLanguageHeader(profile.languages) } } : {})
  };
}

/** Options for chromium.launchPersistentContext, the only launch path used by the project. */
export function buildLaunchOptions(profile: BrowserProfile, options: { headless: boolean }): LaunchOptions & BrowserContextOptions {
  return { headless: options.headless, args: buildLaunchArgs(profile), ...buildContextOptions(profile) };
}

/** Page-level emulation is only needed for values Playwright's context options cannot express. */
export function needsPageOverride(profile: BrowserProfile): boolean {
  return profile.platform !== undefined || profile.languages.length > 1 || profile.userAgent !== undefined;
}

function userAgentDataPlatform(platform: string): string {
  switch (navigatorPlatformFamily(platform)) {
    case "windows": return "Windows";
    case "mac": return "macOS";
    case "chromeos": return "Chrome OS";
    case "linux": return /Android/.test(platform) ? "Android" : "Linux";
    default: return "";
  }
}

/** Mirrors the CDP Emulation.UserAgentMetadata type, which Playwright does not re-export. */
export interface UserAgentMetadata {
  brands: { brand: string; version: string }[];
  fullVersionList: { brand: string; version: string }[];
  fullVersion: string;
  platform: string;
  platformVersion: string;
  architecture: string;
  model: string;
  mobile: boolean;
  bitness: string;
  wow64: boolean;
}

/** Client-hint metadata matching the User-Agent; without it Chromium empties navigator.userAgentData. */
export function userAgentMetadata(userAgent: string, platform: string): UserAgentMetadata | undefined {
  const version = chromeVersionFromUserAgent(userAgent);
  if (!version) return undefined;
  const brand = userAgent.includes("HeadlessChrome/") ? "HeadlessChrome" : "Chromium";
  return {
    brands: [{ brand, version: version.major }, { brand: "Not_A Brand", version: "8" }, ...(brand === "Chromium" ? [] : [{ brand: "Chromium", version: version.major }])],
    fullVersionList: [{ brand, version: version.full }, { brand: "Not_A Brand", version: "8.0.0.0" }],
    fullVersion: version.full,
    platform: userAgentDataPlatform(platform),
    platformVersion: "",
    architecture: /arm|aarch64/i.test(platform) ? "arm" : "x86",
    model: "",
    mobile: /Android|iPhone|iPad/.test(userAgent),
    bitness: "64",
    wow64: false
  };
}

const pageOverrides = new WeakMap<Page, Promise<void>>();

async function overridePage(page: Page, profile: BrowserProfile): Promise<void> {
  let session: CDPSession;
  try { session = await page.context().newCDPSession(page); } catch { return; }
  try {
    const nativeUserAgent = profile.userAgent ?? (await session.send("Browser.getVersion")).userAgent;
    const platform = profile.platform ?? await page.evaluate(() => navigator.platform).catch(() => "");
    const metadata = userAgentMetadata(nativeUserAgent, platform);
    await session.send("Emulation.setUserAgentOverride", {
      userAgent: nativeUserAgent,
      acceptLanguage: profile.languages.join(","),
      platform,
      ...(metadata ? { userAgentMetadata: metadata } : {})
    });
  } catch {
    // The page may close before the override lands; there is nothing left to configure.
  }
}

/**
 * Applies the profile values that context options cannot express to every current and future page.
 * Callers that create a page should await profilePageReady(page) before navigating it.
 */
export function applyProfileToContext(context: BrowserContext, profile: BrowserProfile): void {
  if (!needsPageOverride(profile)) return;
  const track = (page: Page): void => { pageOverrides.set(page, overridePage(page, profile)); };
  for (const page of context.pages()) track(page);
  context.on("page", track);
}

export async function profilePageReady(page: Page): Promise<void> {
  await pageOverrides.get(page);
}

/** The single entry point for launching Chromium with a profile applied. */
export async function launchProfileContext(userDataDir: string, profile: BrowserProfile, options: { headless: boolean }): Promise<BrowserContext> {
  const context = await chromium.launchPersistentContext(userDataDir, buildLaunchOptions(profile, options));
  applyProfileToContext(context, profile);
  return context;
}

/** Returns a page whose profile emulation is in place, reusing the persistent context's initial page. */
export async function openProfilePage(context: BrowserContext): Promise<Page> {
  const page = context.pages()[0] ?? await context.newPage();
  await profilePageReady(page);
  return page;
}
