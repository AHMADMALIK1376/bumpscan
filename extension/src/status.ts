/**
 * The status bar item: the sum of what every project's latest scan found.
 * Nothing here imports `vscode`, so it can be tested on its own.
 */
import { latestScan, type ScanState } from "./lenses.js";

export interface StatusView {
  visible: boolean;
  text: string;
  tooltip: string;
  /** Drawn with the error or warning background when something breaks. */
  tone?: "error" | "warning";
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function statusView(states: Iterable<ScanState>, options: { showWhenClean: boolean }): StatusView {
  const all = [...states];
  const hidden: StatusView = { visible: false, text: "", tooltip: "" };
  if (!all.length) return hidden;

  if (all.some((state) => state.status === "running")) {
    return { visible: true, text: "$(sync~spin) bumpscan", tooltip: "bumpscan is checking your dependencies…" };
  }

  const results = all.flatMap((state) => latestScan(state)?.results ?? []);
  const upgradable = results.filter((r) => !r.error && r.to && r.from !== r.to);
  const breaking = upgradable.reduce((sum, r) => sum + r.breaking, 0);
  const risky = upgradable.reduce((sum, r) => sum + r.risky, 0);
  const failed = all.filter((state) => state.status === "failed").length;

  if (breaking || risky) {
    const worst = upgradable
      .filter((r) => r.breaking || r.risky)
      .sort((a, b) => b.breaking - a.breaking || b.risky - a.risky)
      .slice(0, 5)
      .map((r) => `${r.name} ${r.from} → ${r.to}: ${r.breaking} breaking, ${r.risky} risky`);
    const parts = [breaking ? `$(error) ${breaking} breaking` : "", risky ? `$(warning) ${risky} risky` : ""];
    return {
      visible: true,
      text: `${parts.filter(Boolean).join(" ")}`,
      tooltip: [
        `bumpscan: upgrading would touch ${plural(breaking + risky, "thing")} your code uses`,
        ...worst,
        "",
        "Click to pick an upgrade and see the lines.",
      ].join("\n"),
      tone: breaking ? "error" : "warning",
    };
  }

  if (failed) {
    return {
      visible: true,
      text: "$(warning) bumpscan",
      tooltip: "bumpscan: the last check failed. Click to try again; the details are in the bumpscan output.",
      tone: "warning",
    };
  }

  if (!options.showWhenClean) return hidden;
  return {
    visible: true,
    text: "$(check) bumpscan",
    tooltip: upgradable.length
      ? `bumpscan: ${plural(upgradable.length, "upgrade")} available, none of them breaks your code`
      : "bumpscan: every dependency is up to date",
  };
}
