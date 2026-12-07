import { describe, expect, it } from "vitest";
import type { ScanState } from "../src/lenses.js";
import type { DependencyResult } from "../src/report.js";
import { statusView } from "../src/status.js";

const result = (partial: Partial<DependencyResult> & { name: string }): DependencyResult => ({
  breaking: 0,
  risky: 0,
  ...partial,
});
const done = (...results: DependencyResult[]): ScanState => ({ status: "done", scan: { results, filesScanned: 1 } });

describe("statusView", () => {
  const options = { showWhenClean: false };

  it("is hidden before any scan", () => {
    expect(statusView([], options).visible).toBe(false);
  });

  it("spins while any project is being checked", () => {
    expect(statusView([done(), { status: "running" }], options)).toMatchObject({ visible: true, text: "$(sync~spin) bumpscan" });
  });

  it("adds up what breaks across projects, worst dependency first in the tooltip", () => {
    const view = statusView(
      [
        done(result({ name: "axios", from: "1.0.0", to: "2.0.0", breaking: 2, risky: 1 })),
        done(
          result({ name: "chalk", from: "5.0.0", to: "6.0.0", breaking: 1 }),
          result({ name: "left-pad", from: "1.0.0", to: "1.0.0", breaking: 9 }),
        ),
      ],
      options,
    );
    expect(view).toMatchObject({ visible: true, text: "$(error) 3 breaking $(warning) 1 risky", tone: "error" });
    expect(view.tooltip.split("\n").slice(0, 3)).toEqual([
      "bumpscan: upgrading would touch 4 things your code uses",
      "axios 1.0.0 → 2.0.0: 2 breaking, 1 risky",
      "chalk 5.0.0 → 6.0.0: 1 breaking, 0 risky",
    ]);
  });

  it("uses the warning tone when only risky changes are found", () => {
    expect(statusView([done(result({ name: "a", from: "1.0.0", to: "2.0.0", risky: 2 }))], options)).toMatchObject({
      text: "$(warning) 2 risky",
      tone: "warning",
    });
  });

  it("says when the last check failed", () => {
    expect(statusView([{ status: "failed", error: "offline" }], options)).toMatchObject({
      visible: true,
      text: "$(warning) bumpscan",
    });
  });

  it("hides when nothing breaks, unless asked to stay", () => {
    const clean = [done(result({ name: "a", from: "1.0.0", to: "2.0.0" }))];
    expect(statusView(clean, options).visible).toBe(false);
    expect(statusView(clean, { showWhenClean: true })).toMatchObject({
      visible: true,
      text: "$(check) bumpscan",
      tooltip: "bumpscan: 1 upgrade available, none of them breaks your code",
    });
  });
});
