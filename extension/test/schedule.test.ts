import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scheduler } from "../src/schedule.js";

/** A job that stays running until it is resolved or aborted, and records what happened. */
function controllableJob() {
  const runs: { key: string; signal: AbortSignal; finish: (value: string) => void }[] = [];
  const job = (key: string, signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      runs.push({ key, signal, finish: resolve });
      signal.addEventListener("abort", () => reject(Object.assign(new Error("cancelled"), { name: "Cancelled" })));
    });
  return { runs, job };
}

describe("Scheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("turns requests close together into one run, after the wait", async () => {
    const { runs, job } = controllableJob();
    const scheduler = new Scheduler(job, { delayMs: 2000 });

    scheduler.request("/repo");
    await vi.advanceTimersByTimeAsync(1500);
    scheduler.request("/repo"); // package.json, then the lockfile a moment later
    await vi.advanceTimersByTimeAsync(1500);
    expect(runs).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(600);
    expect(runs.map((r) => r.key)).toEqual(["/repo"]);
    scheduler.dispose();
  });

  it("keeps different folders apart", async () => {
    const { runs, job } = controllableJob();
    const scheduler = new Scheduler(job, { delayMs: 100 });
    scheduler.request("/a");
    scheduler.request("/b");
    await vi.advanceTimersByTimeAsync(100);
    expect(runs.map((r) => r.key).sort()).toEqual(["/a", "/b"]);
    scheduler.dispose();
  });

  it("cancels the run still going when a new one starts, so there is only ever one per folder", async () => {
    const { runs, job } = controllableJob();
    const scheduler = new Scheduler(job, { delayMs: 100 });

    const first = scheduler.start("/repo");
    const second = scheduler.start("/repo");
    await expect(first).rejects.toThrow("cancelled");
    expect(runs[0]!.signal.aborted).toBe(true);
    expect(runs[1]!.signal.aborted).toBe(false);

    runs[1]!.finish("done");
    await expect(second).resolves.toBe("done");
    expect(scheduler.isBusy("/repo")).toBe(false);
  });

  it("starting by hand drops a background run that was waiting", async () => {
    const { runs, job } = controllableJob();
    const scheduler = new Scheduler(job, { delayMs: 2000 });

    scheduler.request("/repo");
    const now = scheduler.start("/repo");
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toHaveLength(1);
    runs[0]!.finish("ok");
    await expect(now).resolves.toBe("ok");
  });

  it("lets the caller cancel a run it started", async () => {
    const { job } = controllableJob();
    const scheduler = new Scheduler(job);
    const controller = new AbortController();
    const run = scheduler.start("/repo", controller.signal);
    controller.abort();
    await expect(run).rejects.toThrow("cancelled");
    expect(scheduler.isBusy("/repo")).toBe(false);
  });

  it("reports background failures, but not cancellations", async () => {
    const onError = vi.fn();
    let calls = 0;
    const scheduler = new Scheduler(
      async (_key: string, signal: AbortSignal) => {
        calls++;
        if (calls === 1) throw new Error("registry unreachable");
        await new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(Object.assign(new Error("x"), { name: "Cancelled" }))),
        );
      },
      { delayMs: 10, onError },
    );

    scheduler.request("/repo");
    await vi.advanceTimersByTimeAsync(10);
    expect(onError).toHaveBeenCalledWith("/repo", expect.objectContaining({ message: "registry unreachable" }));

    scheduler.request("/repo");
    await vi.advanceTimersByTimeAsync(10);
    scheduler.dispose(); // cancels the second run
    await vi.advanceTimersByTimeAsync(10);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("says when a folder is busy, and stops everything on dispose", async () => {
    const { runs, job } = controllableJob();
    const scheduler = new Scheduler(job, { delayMs: 100 });

    scheduler.request("/waiting");
    void scheduler.start("/running").catch(() => {});
    expect(scheduler.isBusy("/waiting")).toBe(true);
    expect(scheduler.isBusy("/running")).toBe(true);
    expect(scheduler.isBusy("/idle")).toBe(false);

    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(runs.map((r) => r.key)).toEqual(["/running"]);
    expect(runs[0]!.signal.aborted).toBe(true);
  });
});
