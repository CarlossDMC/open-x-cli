import type { Notification } from "@open-x/shared";
import type { Config } from "./config.js";
import type { DiscordNotifier } from "./notifier.js";
import { loadState, saveState, type State } from "./state.js";

export interface NotificationWatcherOptions {
  poll: () => Promise<Notification[]>;
  notifier: DiscordNotifier;
  statePath?: string;
  random?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  onError?: (error: unknown) => void;
}

export class NotificationWatcher {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private readonly random: () => number;
  private readonly setTimer: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;

  constructor(private readonly config: Config["watch"], private readonly options: NotificationWatcherOptions) {
    this.random = options.random ?? Math.random;
    this.setTimer = options.setTimer ?? setTimeout;
  }

  start(): void {
    if (!this.config.enabled || this.timer !== undefined) return;
    this.schedule();
  }

  stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async pollNow(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const [notifications, state] = await Promise.all([this.options.poll(), loadState(this.options.statePath)]);
      await this.process(notifications.filter((item) => this.config.types.includes(item.type)), state);
    } finally {
      this.running = false;
    }
  }

  private async process(notifications: Notification[], state: State): Promise<void> {
    const newest = notifications[0]?.id;
    if (newest === undefined) return;
    if (state.lastNotificationId === undefined) {
      await saveState({ ...state, lastNotificationId: newest }, this.options.statePath);
      return;
    }
    const unseen = [];
    for (const notification of notifications) {
      if (notification.id === state.lastNotificationId) break;
      if (!state.deliveredNotificationIds.includes(notification.id)) unseen.push(notification);
    }
    const delivered = [...state.deliveredNotificationIds];
    for (const notification of unseen.reverse()) {
      await this.options.notifier.xEvent(notification);
      delivered.push(notification.id);
      await saveState({ lastNotificationId: notification.id, deliveredNotificationIds: delivered.slice(-1000) }, this.options.statePath);
    }
    await saveState({ lastNotificationId: newest, deliveredNotificationIds: delivered.slice(-1000) }, this.options.statePath);
  }

  private schedule(): void {
    const base = this.config.intervalMinutes * 60_000;
    const delay = base * (0.7 + this.random() * 0.6);
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      void this.pollNow().catch((error: unknown) => this.options.onError?.(error)).finally(() => this.schedule());
    }, delay);
    this.timer.unref?.();
  }
}
