/**
 * Runs one job per key (a project folder): calls that come close together become one run,
 * and starting a run cancels the one still going for the same key. So `npm install`
 * writing package.json and the lockfile triggers one scan, and there is never more than
 * one scan per folder. Nothing here imports `vscode`, so it can be tested on its own.
 */

export type Job<T> = (key: string, signal: AbortSignal) => Promise<T>;

export interface SchedulerOptions {
  /** How long to wait after the last request before running. */
  delayMs?: number;
  /** Called with what a requested (background) run threw, other than being cancelled. */
  onError?: (key: string, error: unknown) => void;
}

export class Scheduler<T> {
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly running = new Map<string, AbortController>();
  private readonly delayMs: number;

  constructor(
    private readonly job: Job<T>,
    private readonly options: SchedulerOptions = {},
  ) {
    this.delayMs = options.delayMs ?? 2000;
  }

  /** Asks for a run soon. Each new request for the same key restarts the wait. */
  request(key: string): void {
    const timer = this.waiting.get(key);
    if (timer) clearTimeout(timer);
    this.waiting.set(
      key,
      setTimeout(() => {
        this.waiting.delete(key);
        this.start(key).catch((error) => {
          if (!isAbort(error)) this.options.onError?.(key, error);
        });
      }, this.delayMs),
    );
  }

  /**
   * Runs now, cancelling a run still going for this key and any run waiting to start.
   * `signal` lets the caller cancel this run too, e.g. from a Cancel button.
   */
  async start(key: string, signal?: AbortSignal): Promise<T> {
    const timer = this.waiting.get(key);
    if (timer) clearTimeout(timer);
    this.waiting.delete(key);
    this.running.get(key)?.abort();

    const controller = new AbortController();
    this.running.set(key, controller);
    const forward = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener("abort", forward, { once: true });
    try {
      return await this.job(key, controller.signal);
    } finally {
      signal?.removeEventListener("abort", forward);
      if (this.running.get(key) === controller) this.running.delete(key);
    }
  }

  /** Whether a run for this key is going or waiting to start. */
  isBusy(key: string): boolean {
    return this.running.has(key) || this.waiting.has(key);
  }

  /** Stops everything: waiting runs never start and running ones are cancelled. */
  dispose(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }
}

/** A run that was cancelled rejects with an abort, which is not worth reporting. */
function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "Cancelled");
}
