export type QueuePriority = "interactive" | "background";

interface Job<T> {
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export class SerialQueue {
  private readonly interactive: Array<Job<unknown>> = [];
  private readonly background: Array<Job<unknown>> = [];
  private running = false;

  enqueue<T>(run: () => Promise<T>, priority: QueuePriority = "interactive"): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job<T> = { run, resolve, reject };
      const target = priority === "interactive" ? this.interactive : this.background;
      target.push(job as Job<unknown>);
      void this.drain();
    });
  }

  get size(): number {
    return this.interactive.length + this.background.length + (this.running ? 1 : 0);
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      let job: Job<unknown> | undefined;
      while ((job = this.interactive.shift() ?? this.background.shift())) {
        try {
          job.resolve(await job.run());
        } catch (error) {
          job.reject(error);
        }
      }
    } finally {
      this.running = false;
      if (this.interactive.length > 0 || this.background.length > 0) void this.drain();
    }
  }
}
