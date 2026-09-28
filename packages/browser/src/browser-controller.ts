import { access, mkdir } from "node:fs/promises";
import type { ErrorCode, Notification, Result, Tweet } from "@open-x/shared";
import { normalizeCreateTweet, normalizeNotifications, normalizeTimeline } from "@open-x/shared";
import { chromium, type BrowserContext, type Cookie, type Locator, type Page, type Response } from "playwright";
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

export type SearchSort = "top" | "latest";

/** X search page URL; "top" is X's default ranking and "latest" is the reverse-chronological tab. */
export function searchUrl(query: string, sort: SearchSort): string {
  return `https://x.com/search?q=${encodeURIComponent(query)}&src=typed_query${sort === "latest" ? "&f=live" : ""}`;
}

export function replyIntentUrl(tweetId: string): string {
  return `https://x.com/intent/post?in_reply_to=${encodeURIComponent(tweetId)}`;
}

export interface BrowserDriver {
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<{ browserRunning: boolean; loggedIn: boolean | null; headless: boolean }>;
  timeline(count: number): Promise<Tweet[]>;
  notifications(count: number, mentionsOnly: boolean): Promise<Notification[]>;
  search(query: string, count: number, sort: SearchSort): Promise<Tweet[]>;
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

async function composerText(composer: Locator): Promise<string> {
  return (await composer.innerText()).replaceAll("\r\n", "\n").replace(/\n$/, "");
}

/** Waits until the composer shows the expected text on two consecutive reads, or returns the last text seen. */
async function settledComposerText(composer: Locator, expected: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let previous: string | undefined;
  for (;;) {
    const current = await composerText(composer);
    if (current === expected && previous === expected) return current;
    if (Date.now() >= deadline) return current;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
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

  async search(query: string, count: number, sort: SearchSort): Promise<Tweet[]> {
    return this.readResponses(searchUrl(query, sort), "SearchTimeline", count, normalizeTimeline);
  }

  async post(id: string, text: string, mediaPaths: string[], dryRun: boolean): Promise<Result> {
    const page = await this.getPage();
    await page.goto("https://x.com/compose/post", { waitUntil: "domcontentloaded" });
    return this.write(page, page.locator("body"), id, text, mediaPaths, dryRun);
  }

  async reply(id: string, tweetId: string, text: string, mediaPaths: string[], dryRun: boolean): Promise<Result> {
    const page = await this.getPage();
    // The intent URL binds the composer to this exact tweet. Clicking a reply button on the status page is ambiguous,
    // because X renders the parent tweets of a conversation above the target.
    await page.goto(replyIntentUrl(tweetId), { waitUntil: "domcontentloaded" });
    await this.requireLoggedIn(page);
    // The page also keeps an inline composer behind the modal; only the modal is bound to in_reply_to.
    const dialog = page.locator(selectors.dialog).filter({ has: page.locator(selectors.composer) }).first();
    try {
      await dialog.getByText(selectors.replyContext).first().waitFor({ state: "visible", timeout: 20_000 });
    } catch {
      throw new BrowserAutomationError("SELECTOR_NOT_FOUND", "X did not open a reply composer for this tweet; nothing was published", { tweet_id: tweetId });
    }
    return this.write(page, dialog, id, text, mediaPaths, dryRun, tweetId);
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

  /** Fills, verifies and submits the composer inside scope, so a page with several composers cannot publish through the wrong one. */
  private async write(page: Page, scope: Locator, id: string, text: string, mediaPaths: string[], dryRun: boolean, inReplyTo?: string): Promise<Result> {
    await this.requireLoggedIn(page);
    const composer = scope.locator(selectors.composer).first();
    let actual = "";
    // The composer can re-mount right after navigation and drop freshly typed text, so refill once if it comes back empty.
    for (let attempt = 0; attempt < 2 && actual !== text; attempt += 1) {
      try {
        await composer.fill(text);
      } catch (error) {
        throw new BrowserAutomationError("SELECTOR_NOT_FOUND", `Unable to fill the X composer: ${error instanceof Error ? error.message : String(error)}`);
      }
      actual = await settledComposerText(composer, text);
      if (actual !== "") break;
    }
    if (actual !== text) {
      await composer.fill("");
      throw new BrowserAutomationError("X_ERROR", "Composer text diverged from the requested text; publication was cancelled", { expected: text, actual });
    }
    if (dryRun) {
      await composer.fill("");
      return { id, ok: true, data: { validated: true } };
    }
    if (mediaPaths.length > 0) await scope.locator(selectors.fileInput).first().setInputFiles(mediaPaths);
    const button = scope.locator(selectors.postButton).first();
    try {
      await button.waitFor({ state: "visible", timeout: mediaPaths.length > 0 ? 120_000 : 30_000 });
      const responsePromise = page.waitForResponse((response) => operationMatches(response, "CreateTweet"), { timeout: 60_000 });
      await button.click({ timeout: mediaPaths.length > 0 ? 120_000 : 30_000 });
      const response = await responsePromise;
      const payload: unknown = await response.json();
      const created = normalizeCreateTweet(payload);
      if ("error" in created) throw new BrowserAutomationError("X_ERROR", created.error);
      const confirmed = normalizeTimeline(payload).find((value) => value.id === created.id);
      if (inReplyTo && confirmed && confirmed.in_reply_to !== inReplyTo) {
        throw new BrowserAutomationError("X_ERROR", "The reply was published, but X attached it to a different tweet", {
          outcome: "published",
          tweet: confirmed,
          expected_in_reply_to: inReplyTo,
          actual_in_reply_to: confirmed.in_reply_to ?? null
        });
      }
      // Without X's confirmation, in_reply_to is left out rather than assumed.
      const tweet = confirmed ?? {
        id: created.id,
        url: `https://x.com/i/status/${created.id}`,
        author: { handle: "unknown", name: "unknown" },
        text,
        created_at: new Date().toISOString(),
        media: [],
        metrics: { likes: 0, reposts: 0, replies: 0, views: 0 }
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
