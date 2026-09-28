export interface RateLimitOptions {
  minDelayMs: number;
  maxDelayMs: number;
  maxActionsPerHour: number;
  now?: () => number;
  random?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export class LocalRateLimiter {
  private readonly timestamps: number[] = [];
  private lastActionAt: number | undefined;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(private readonly options: RateLimitOptions) {
    if (options.maxDelayMs < options.minDelayMs) throw new RangeError("maxDelayMs must be at least minDelayMs");
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  retryAfterSeconds(): number | undefined {
    const now = this.now();
    this.prune(now);
    if (this.timestamps.length < this.options.maxActionsPerHour) return undefined;
    return Math.max(1, Math.ceil(((this.timestamps[0] ?? now) + 3_600_000 - now) / 1000));
  }

  async waitAndRecord(): Promise<void> {
    const retryAfter = this.retryAfterSeconds();
    if (retryAfter !== undefined) {
      const error = new Error("Local hourly action limit reached");
      Object.assign(error, { code: "RATE_LIMITED_LOCAL", retryAfter });
      throw error;
    }
    const now = this.now();
    const delay = this.options.minDelayMs + this.random() * (this.options.maxDelayMs - this.options.minDelayMs);
    if (this.lastActionAt !== undefined) await this.sleep(Math.max(0, this.lastActionAt + delay - now));
    const recordedAt = this.now();
    this.timestamps.push(recordedAt);
    this.lastActionAt = recordedAt;
  }

  private prune(now: number): void {
    while (this.timestamps.length > 0 && (this.timestamps[0] ?? now) <= now - 3_600_000) this.timestamps.shift();
  }
}
