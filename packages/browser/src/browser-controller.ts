import { access, mkdir } from "node:fs/promises";
import type { ErrorCode, Notification, Result, Tweet } from "@open-x/shared";
import { normalizeCreateTweet, normalizeNotifications, normalizeTimeline } from "@open-x/shared";
import { chromium, type BrowserContext, type Cookie, type Page, type Response } from "playwright";
import { launchProfileContext, openProfilePage, profilePageReady, resolveBrowserProfile, type BrowserProfile } from "./profile.js";
import { selectors } from "./selectors.js";

export interface BrowserControllerOptions {
  userDataDir: string;
  headless: boolean;
  profile?: BrowserProfile;
}

export interface ExportedCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string | null;
}

export interface BrowserDriver {
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<{ browserRunning: boolean; loggedIn: boolean | null; headless: boolean }>;
  timeline(count: number): Promise<Tweet[]>;
  notifications(count: number, mentionsOnly: boolean): Promise<Notification[]>;
  post(id: string, text: string, mediaPaths: string[], dryRun: boolean): Promise<Result>;
  reply(id: string, tweetId: string, text: string, mediaPaths: string[], dryRun: boolean): Promise<Result>;
}

export class BrowserAutomationError extends Error {
  constructor(public readonly code: ErrorCode, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
  }
}

function operationMatches(response: Response, operation: string): boolean {
  const url = response.url();
  const operationName = url.match(/\/graphql\/[^/]+\/([^/?]+)/)?.[1];
  return operationName === operation || (operation === "HomeTimeline" && operationName === "HomeLatestTimeline");
}

async function waitForPayload(payloads: unknown[], start: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (payloads.length <= start && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  return payloads.length > start;
}

export class BrowserController implements BrowserDriver {
  private context: BrowserContext | undefined;
  private page: Page | undefined;

  private readonly profile: BrowserProfile;

  constructor(private readonly options: BrowserControllerOptions) {
    this.profile = options.profile ?? resolveBrowserProfile();
  }

  get running(): boolean {
    return this.context !== undefined;
  }

  get headless(): boolean {
    return this.options.headless;
  }

  static async installed(): Promise<boolean> {
    try { await access(chromium.executablePath()); return true; } catch { return false; }
  }

  async start(): Promise<void> {
    if (this.context !== undefined) return;
    if (!(await BrowserController.installed())) {
      throw new BrowserAutomationError("BROWSER_NOT_RUNNING", "Playwright Chromium is not installed. Run `pnpm exec playwright install chromium`.");
    }
    await mkdir(this.options.userDataDir, { recursive: true, mode: 0o700 });
    this.context = await launchProfileContext(this.options.userDataDir, this.profile, { headless: this.options.headless });
    this.context.setDefaultTimeout(30_000);
    this.context.setDefaultNavigationTimeout(45_000);
    this.context.once("close", () => { this.context = undefined; this.page = undefined; });
    this.page = await openProfilePage(this.context);
    await this.page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
  }

  async stop(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    this.page = undefined;
    await context?.close();
  }

  async status(): Promise<{ browserRunning: boolean; loggedIn: boolean | null; headless: boolean }> {
    if (!this.context) return { browserRunning: false, loggedIn: null, headless: this.options.headless };
    const page = await this.getPage();
    if (!page.url().startsWith("https://x.com/")) await page.goto("https://x.com/home", { waitUntil: "domcontentloaded" });
    return { browserRunning: true, loggedIn: await this.isLoggedIn(page), headless: this.options.headless };
  }

  async timeline(count: number): Promise<Tweet[]> {
    return this.readResponses("https://x.com/home", "HomeTimeline", count, normalizeTimeline);
  }

  async notifications(count: number, mentionsOnly: boolean): Promise<Notification[]> {
    return this.readResponses(
      mentionsOnly ? "https://x.com/notifications/mentions" : "https://x.com/notifications",
      "NotificationsTimeline",
      count,
      normalizeNotifications
    );
  }

  async post(id: string, text: string, mediaPaths: string[], dryRun: boolean): Promise<Result> {
    const page = await this.getPage();
    await page.goto("https://x.com/compose/post", { waitUntil: "domcontentloaded" });
    return this.write(page, id, text, mediaPaths, dryRun);
  }

  async reply(id: string, tweetId: string, text: string, mediaPaths: string[], dryRun: boolean): Promise<Result> {
    const page = await this.getPage();
    await page.goto(`https://x.com/i/status/${tweetId}`, { waitUntil: "domcontentloaded" });
    await this.requireLoggedIn(page);
    const reply = page.locator(selectors.replyButton).first();
    await reply.click();
    return this.write(page, id, text, mediaPaths, dryRun, tweetId);
  }

  private async getPage(): Promise<Page> {
    if (!this.context) throw new BrowserAutomationError("BROWSER_NOT_RUNNING", "Headless browser is not running");
    if (!this.page || this.page.isClosed()) this.page = this.context.pages()[0] ?? await this.context.newPage();
    await profilePageReady(this.page);
    return this.page;
  }

  private async isLoggedIn(page: Page): Promise<boolean> {
    if (page.url().includes("/i/flow/login")) return false;
    await page.locator(`${selectors.loggedInMarker}, ${selectors.loginMarker}`).first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
    return await page.locator(selectors.loggedInMarker).count() > 0;
  }

  private async requireLoggedIn(page: Page): Promise<void> {
    if (!(await this.isLoggedIn(page))) throw new BrowserAutomationError("NOT_LOGGED_IN", "The persistent browser profile is not logged in to X");
  }

  private async readResponses<T extends { id: string }>(
    url: string,
    operation: string,
    count: number,
    normalize: (payload: unknown) => T[]
  ): Promise<T[]> {
    const page = await this.getPage();
    const payloads: unknown[] = [];
    const graphqlOperations = new Set<string>();
    const responseHandler = (response: Response): void => {
      const operationName = response.url().match(/\/graphql\/[^/]+\/([^/?]+)/)?.[1];
      if (operationName) graphqlOperations.add(operationName);
      if (operationMatches(response, operation)) void response.json().then((payload: unknown) => payloads.push(payload)).catch(() => undefined);
    };
    page.on("response", responseHandler);
    try {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await this.requireLoggedIn(page);
      if (!(await waitForPayload(payloads, 0, 15_000))) {
        throw new BrowserAutomationError("TIMEOUT", `No ${operation} response was captured`, {
          page_url: page.url(),
          page_title: await page.title().catch(() => ""),
          graphql_operations: [...graphqlOperations]
        });
      }
      const items = new Map<string, T>();
      let consumed = 0;
      let noProgress = 0;
      for (let scroll = 0; scroll < 8 && items.size < count && noProgress < 2; scroll += 1) {
        for (const payload of payloads.slice(consumed)) for (const item of normalize(payload)) items.set(item.id, item);
        consumed = payloads.length;
        if (items.size >= count) break;
        const sizeBefore = items.size;
        await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "auto" }));
        await waitForPayload(payloads, consumed, 4_000);
        for (const payload of payloads.slice(consumed)) for (const item of normalize(payload)) items.set(item.id, item);
        consumed = payloads.length;
        noProgress = items.size === sizeBefore ? noProgress + 1 : 0;
      }
      return [...items.values()].slice(0, count);
    } finally {
      page.off("response", responseHandler);
    }
  }

  private async write(page: Page, id: string, text: string, mediaPaths: string[], dryRun: boolean, inReplyTo?: string): Promise<Result> {
    await this.requireLoggedIn(page);
    const composer = page.locator(selectors.composer).first();
    try {
      await composer.fill(text);
    } catch (error) {
      throw new BrowserAutomationError("SELECTOR_NOT_FOUND", `Unable to fill the X composer: ${error instanceof Error ? error.message : String(error)}`);
    }
    const actual = (await composer.innerText()).replaceAll("\r\n", "\n").replace(/\n$/, "");
    if (actual !== text) {
      await composer.fill("");
      throw new BrowserAutomationError("X_ERROR", "Composer text diverged from the requested text; publication was cancelled");
    }
    if (dryRun) {
      await composer.fill("");
      return { id, ok: true, data: { validated: true } };
    }
    if (mediaPaths.length > 0) await page.locator(selectors.fileInput).first().setInputFiles(mediaPaths);
    const button = page.locator(selectors.postButton).first();
    try {
      await button.waitFor({ state: "visible", timeout: mediaPaths.length > 0 ? 120_000 : 30_000 });
      const responsePromise = page.waitForResponse((response) => operationMatches(response, "CreateTweet"), { timeout: 60_000 });
      await button.click({ timeout: mediaPaths.length > 0 ? 120_000 : 30_000 });
      const response = await responsePromise;
      const payload: unknown = await response.json();
      const created = normalizeCreateTweet(payload);
      if ("error" in created) throw new BrowserAutomationError("X_ERROR", created.error);
      const tweet = normalizeTimeline(payload).find((value) => value.id === created.id) ?? {
        id: created.id,
        url: `https://x.com/i/status/${created.id}`,
        author: { handle: "unknown", name: "unknown" },
        text,
        created_at: new Date().toISOString(),
        media: [],
        metrics: { likes: 0, reposts: 0, replies: 0, views: 0 },
        ...(inReplyTo ? { in_reply_to: inReplyTo } : {})
      };
      return { id, ok: true, data: { tweet } };
    } catch (error) {
      if (error instanceof BrowserAutomationError) throw error;
      const mediaError = await page.locator(selectors.mediaError).first().textContent().catch(() => null);
      if (mediaError) throw new BrowserAutomationError("MEDIA_REJECTED", mediaError.trim());
      throw new BrowserAutomationError("TIMEOUT", "Timed out waiting for X to confirm the post", { outcome_uncertain: true });
    }
  }
}

export async function runInteractiveLogin(userDataDir: string, profile = resolveBrowserProfile(), timeoutMs = 10 * 60_000): Promise<void> {
  if (!(await BrowserController.installed())) throw new Error("Playwright Chromium is not installed. Run `pnpm exec playwright install chromium`.");
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const context = await launchProfileContext(userDataDir, profile, { headless: false });
  try {
    const page = await openProfilePage(context);
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded" });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!page.url().includes("/i/flow/login") && await page.locator(selectors.loggedInMarker).count() > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Login was not completed within ten minutes");
  } finally {
    await context.close();
  }
}

export async function importCookies(userDataDir: string, exported: ExportedCookie[], profile = resolveBrowserProfile()): Promise<number> {
  if (!(await BrowserController.installed())) throw new Error("Playwright Chromium is not installed. Run `x browser install`.");
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const context = await launchProfileContext(userDataDir, profile, { headless: true });
  try {
    const cookies: Cookie[] = exported.map((cookie) => {
      if (!cookie.name || typeof cookie.value !== "string" || !cookie.domain) throw new Error("Each cookie must contain name, value, and domain");
      const sameSite = cookie.sameSite === "strict" ? "Strict" : cookie.sameSite === "lax" ? "Lax" : cookie.sameSite === "no_restriction" ? "None" : undefined;
      return {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path ?? "/",
        expires: cookie.expirationDate ?? -1,
        httpOnly: cookie.httpOnly ?? false,
        secure: cookie.secure ?? false,
        sameSite: sameSite ?? "Lax"
      };
    });
    await context.addCookies(cookies);
    return cookies.length;
  } finally {
    await context.close();
  }
}
