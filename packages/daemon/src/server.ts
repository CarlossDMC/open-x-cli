import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { BrowserAutomationError, BrowserController, resolveBrowserProfile, type BrowserDriver } from "@open-x/browser";
import { EnvelopeSchema, PROTOCOL_VERSION, ResultSchema, type ClientCommand, type ErrorCode, type Result } from "@open-x/shared";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import type { Config } from "./config.js";
import { prepareMedia } from "./media.js";
import { DiscordNotifier } from "./notifier.js";
import { resolvePaths } from "./paths.js";
import { SerialQueue, type QueuePriority } from "./queue.js";
import { LocalRateLimiter } from "./rate-limit.js";
import { logFailure } from "./log.js";
import { NotificationWatcher } from "./watcher.js";

export interface DaemonServerOptions {
  host?: string;
  handshakeTimeoutMs?: number;
  browser?: BrowserDriver;
}

function tokensEqual(expected: string, received: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(received);
  return left.byteLength === right.byteLength && left.byteLength > 0 && timingSafeEqual(left, right);
}

function errorResult(id: string, code: ErrorCode, message: string, details?: Record<string, unknown>): Result {
  return ResultSchema.parse({ id, ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } });
}

function sendJson(socket: WebSocket, value: unknown): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

export class DaemonServer {
  private server: WebSocketServer | undefined;
  private readonly clients = new Set<WebSocket>();
  private readonly queue = new SerialQueue();
  private readonly limiter: LocalRateLimiter;
  private readonly host: string;
  private readonly handshakeTimeoutMs: number;
  private readonly notifier: DiscordNotifier;
  private readonly watcher: NotificationWatcher | undefined;
  private readonly browser: BrowserDriver;

  constructor(private readonly config: Config, options: DaemonServerOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000;
    this.browser = options.browser ?? new BrowserController({
      userDataDir: resolvePaths().browserProfile,
      headless: config.browser.headless,
      profile: resolveBrowserProfile(config.browser.profile)
    });
    this.notifier = new DiscordNotifier(config.discord);
    this.limiter = new LocalRateLimiter({
      minDelayMs: config.rateLimit.minDelaySec * 1000,
      maxDelayMs: config.rateLimit.maxDelaySec * 1000,
      maxActionsPerHour: config.rateLimit.maxActionsPerHour
    });
    this.watcher = config.watch.enabled && Boolean(config.discord.webhookUrl) ? new NotificationWatcher(config.watch, {
      notifier: this.notifier,
      poll: async () => this.queue.enqueue(async () => {
        await this.limiter.waitAndRecord();
        return this.browser.notifications(100, false);
      }, "background"),
      onError: (error) => logFailure("notification watcher poll failed", error)
    }) : undefined;
  }

  async start(): Promise<number> {
    if (this.server !== undefined) throw new Error("Daemon server is already started");
    if (!this.config.token) throw new Error("Internal authentication token is not configured");
    await this.browser.start();
    const server = new WebSocketServer({ host: this.host, port: this.config.port, maxPayload: 2 * 1024 * 1024 });
    this.server = server;
    server.on("connection", (socket) => this.accept(socket));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
    } catch (error) {
      this.server = undefined;
      await this.browser.stop();
      throw error;
    }
    this.watcher?.start();
    return (server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.watcher?.stop();
    for (const client of this.clients) client.close(1001, "Daemon shutting down");
    if (server !== undefined) await new Promise<void>((resolve) => server.close(() => resolve()));
    await this.browser.stop();
  }

  private accept(socket: WebSocket): void {
    let authenticated = false;
    const timer = setTimeout(() => socket.close(4401, "Authentication timeout"), this.handshakeTimeoutMs);
    socket.once("message", (raw, binary) => {
      if (binary) {
        clearTimeout(timer);
        socket.close(4400, "Expected hello message");
        return;
      }
      try {
        const envelope = EnvelopeSchema.parse(JSON.parse(raw.toString()));
        if (envelope.kind !== "hello" || !tokensEqual(this.config.token, envelope.token)) {
          clearTimeout(timer);
          socket.close(4401, "Authentication failed");
          return;
        }
      } catch {
        clearTimeout(timer);
        socket.close(4400, "Invalid hello message");
        return;
      }
      authenticated = true;
      clearTimeout(timer);
      this.registerClient(socket);
    });
    socket.on("error", () => { if (!authenticated) clearTimeout(timer); });
  }

  private registerClient(socket: WebSocket): void {
    this.clients.add(socket);
    socket.on("message", (raw, binary) => { if (!binary) void this.onClientMessage(socket, raw); });
    socket.once("close", () => this.clients.delete(socket));
  }

  private async onClientMessage(socket: WebSocket, raw: RawData): Promise<void> {
    let command: ClientCommand;
    try {
      const envelope = EnvelopeSchema.parse(JSON.parse(raw.toString()));
      if (envelope.kind !== "client-command") return;
      command = envelope.command;
    } catch {
      socket.close(4400, "Invalid protocol message");
      return;
    }
    if (command.type === "notify") {
      sendJson(socket, { kind: "result", version: PROTOCOL_VERSION, result: await this.sendManualNotification(command) });
      return;
    }
    try {
      const priority: QueuePriority = "interactive";
      const result = command.type === "status" ? await this.dispatch(command) : await this.queue.enqueue(async () => {
        await this.limiter.waitAndRecord();
        return this.dispatch(command);
      }, priority);
      sendJson(socket, { kind: "result", version: PROTOCOL_VERSION, result });
      if ((command.type === "post" || command.type === "reply") && !command.dryRun) void this.notifier.action(result).catch((error: unknown) => logFailure("discord action notification failed", error));
      this.reportHealth(result);
    } catch (error) {
      const result = this.fromError(command.id, error);
      sendJson(socket, { kind: "result", version: PROTOCOL_VERSION, result });
      if ((command.type === "post" || command.type === "reply") && !command.dryRun) void this.notifier.action(result).catch((error: unknown) => logFailure("discord action notification failed", error));
      this.reportHealth(result);
    }
  }

  private async sendManualNotification(command: Extract<ClientCommand, { type: "notify" }>): Promise<Result> {
    try {
      if (!this.config.discord.webhookUrl || !this.config.discord.events.manual) throw new Error("Discord manual notifications are not configured");
      await this.notifier.manual(command.text);
      return ResultSchema.parse({ id: command.id, ok: true, data: { delivered: true } });
    } catch (error) {
      return errorResult(command.id, "DISCORD_ERROR", error instanceof Error ? error.message : String(error));
    }
  }

  private async dispatch(command: Exclude<ClientCommand, { type: "notify" }>): Promise<Result> {
    switch (command.type) {
      case "status":
        return ResultSchema.parse({ id: command.id, ok: true, data: { status: await this.browser.status() } });
      case "timeline":
        return ResultSchema.parse({ id: command.id, ok: true, data: { tweets: await this.browser.timeline(command.count) } });
      case "notifications":
        return ResultSchema.parse({ id: command.id, ok: true, data: { notifications: await this.browser.notifications(command.count, command.mentionsOnly) } });
      case "search":
        return ResultSchema.parse({ id: command.id, ok: true, data: { tweets: await this.browser.search(command.query, command.count, command.sort) } });
      case "post": {
        const media = await prepareMedia(command.mediaPaths);
        return this.browser.post(command.id, command.text, media.map((item) => item.path), command.dryRun);
      }
      case "reply": {
        const media = await prepareMedia(command.mediaPaths);
        return this.browser.reply(command.id, command.tweetId, command.text, media.map((item) => item.path), command.dryRun);
      }
    }
  }

  private fromError(id: string, error: unknown): Result {
    if (error instanceof BrowserAutomationError) return errorResult(id, error.code, error.message, error.details);
    const typed = error as Error & { code?: ErrorCode; retryAfter?: number };
    const code = typed.code ?? "X_ERROR";
    const details = typed.retryAfter === undefined ? undefined : { retry_after: typed.retryAfter };
    return errorResult(id, code, typed.message ?? String(error), details);
  }

  private reportHealth(result: Result): void {
    if (result.ok) return;
    const keys: Partial<Record<ErrorCode, string>> = {
      BROWSER_NOT_RUNNING: "browser",
      NOT_LOGGED_IN: "login",
      RATE_LIMITED_LOCAL: "rate-limit",
      SELECTOR_NOT_FOUND: "selector"
    };
    const key = keys[result.error.code];
    if (key !== undefined) void this.notifier.health(key, result.error.code.toLowerCase().replaceAll("_", " "), result.error).catch((error: unknown) => logFailure("discord health notification failed", error));
  }
}
