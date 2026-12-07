/**
 * The lines bumpscan writes above each dependency in package.json.
 * Nothing here imports `vscode`, so it can be tested on its own.
 */
import type { DependencyResult, ProjectScan } from "./report.js";

/** The sections of package.json that list packages from npm. */
export const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

export interface DependencyPosition {
  name: string;
  section: string;
  /** 0-based, where the name's opening quote is. */
  line: number;
  character: number;
}

export interface Lens {
  line: number;
  character: number;
  title: string;
  tooltip?: string;
  /** What clicking it does. Absent for a lens that is only information. */
  command?: { id: string; args: unknown[] };
}

/**
 * Where each dependency is written in package.json. Reads the text itself rather than
 * the parsed JSON, because the editor needs lines and columns, and it keeps working
 * while the file is half-edited and not valid JSON.
 */
export function dependencyPositions(text: string): DependencyPosition[] {
  return readPositions(text).dependencies;
}

/** Where the dependency sections and the dependencies in them are written. */
export function readPositions(text: string): {
  sections: { name: string; line: number; character: number }[];
  dependencies: DependencyPosition[];
} {
  const found: DependencyPosition[] = [];
  const sections: { name: string; line: number; character: number }[] = [];
  let depth = 0;
  let line = 0;
  let lineStart = 0;
  /** The section we are inside, when its object is at depth 2. */
  let section: string | undefined;
  /** The last string read, and where it started, until we see whether a `:` follows. */
  let pending: { value: string; line: number; character: number } | undefined;
  /** A section name was read at depth 1 and its `{` is expected next. */
  let opening: string | undefined;

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\n") {
      line++;
      lineStart = i + 1;
      continue;
    }
    if (char === '"') {
      const start = i;
      let value = "";
      for (i++; i < text.length && text[i] !== '"' && text[i] !== "\n"; i++) {
        if (text[i] === "\\") i++;
        value += text[i] ?? "";
      }
      pending = { value, line, character: start - lineStart };
      continue;
    }
    if (char === ":" && pending) {
      if (depth === 1 && DEPENDENCY_SECTIONS.includes(pending.value)) {
        opening = pending.value;
        sections.push({ name: pending.value, line: pending.line, character: pending.character });
      } else if (depth === 2 && section) found.push({ name: pending.value, section, line: pending.line, character: pending.character });
      pending = undefined;
      continue;
    }
    if (char === "{") {
      depth++;
      if (depth === 2 && opening) section = opening;
      opening = undefined;
    } else if (char === "}") {
      if (depth === 2) section = undefined;
      depth = Math.max(0, depth - 1);
    } else if (char === "[") {
      depth++;
    } else if (char === "]") {
      depth = Math.max(0, depth - 1);
    } else if (char === ",") {
      opening = undefined;
    }
    if (char !== ":" && !/\s/.test(char)) pending = undefined;
  }
  return { sections, dependencies: found };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The text above one dependency, or nothing when it is up to date. */
export function lensTitle(result: DependencyResult): { title: string; tooltip: string } | undefined {
  if (result.error) {
    return { title: "$(question) bumpscan: could not check", tooltip: result.error };
  }
  if (!result.to || result.from === result.to) return undefined;

  const parts = [`${result.to} available`];
  if (result.breaking) parts.push(`$(error) ${result.breaking} breaking`);
  if (result.risky) parts.push(`$(warning) ${result.risky} risky`);
  if (result.deprecated) parts.push(`$(history) ${result.deprecated} deprecated`);
  if (!result.breaking && !result.risky) parts.push("$(check) safe for your code");

  const verdict = result.breaking
    ? `${plural(result.breaking, "change")} you use will break`
    : result.risky
      ? `${plural(result.risky, "change")} you use might break`
      : "nothing you use breaks";
  return {
    title: parts.join(" · "),
    tooltip: `${result.name} ${result.from} → ${result.to}: ${verdict}. Click to see the lines.`,
  };
}

/** What a project's scan looks like to the editor, as the lenses and status bar see it. */
export type ScanState =
  | { status: "running"; previous?: ProjectScan }
  | { status: "done"; scan: ProjectScan }
  | { status: "failed"; error: string; previous?: ProjectScan };

/** The last finished scan, kept while a new one runs so the lenses don't flicker away. */
export function latestScan(state: ScanState | undefined): ProjectScan | undefined {
  if (!state) return undefined;
  return state.status === "done" ? state.scan : state.previous;
}

/** The one line at the top of the dependencies, saying what bumpscan is doing. */
function headerLens(state: ScanState | undefined, at: { line: number; character: number }, cwd: string): Lens {
  const base = { line: at.line, character: at.character };
  const check = { id: "bumpscan.checkAll", args: [cwd] };

  if (state?.status === "running") return { ...base, title: "$(sync~spin) bumpscan: checking your dependencies…" };
  if (state?.status === "failed") {
    return { ...base, title: "$(warning) bumpscan: check failed, click to retry", tooltip: state.error, command: check };
  }
  if (!state) {
    return {
      ...base,
      title: "$(search) bumpscan: check for upgrades that break your code",
      tooltip: "Downloads the newest version of each dependency and checks it against your code.",
      command: check,
    };
  }

  const upgradable = state.scan.results.filter((r) => !r.error && r.to && r.from !== r.to);
  const breaking = upgradable.filter((r) => r.breaking).length;
  const title = !upgradable.length
    ? "$(check) bumpscan: everything is up to date"
    : breaking
      ? `$(error) bumpscan: ${plural(breaking, "upgrade")} would break your code, ${upgradable.length - breaking} safe`
      : `$(check) bumpscan: ${plural(upgradable.length, "upgrade")}, none of them breaks your code`;
  return { ...base, title, tooltip: "Click to check again.", command: check };
}

/**
 * Every lens for one package.json: a header line above the first dependency section,
 * and one line above each dependency with an upgrade (none above those up to date).
 * `cwd` is the project the scan ran in, so a click checks that same project.
 */
export function dependencyLenses(
  text: string,
  state: ScanState | undefined,
  options: { cwd: string },
): Lens[] {
  const { sections, dependencies: positions } = readPositions(text);
  if (!sections.length) return [];

  // On the first section's own line, so it never shares a line with a dependency's lens.
  const lenses: Lens[] = [headerLens(state, sections[0]!, options.cwd)];

  const scan = latestScan(state);
  if (!scan) return lenses;

  const byName = new Map(scan.results.map((result) => [result.name, result]));
  for (const position of positions) {
    const result = byName.get(position.name);
    const shown = result && lensTitle(result);
    if (!shown) continue;
    lenses.push({
      line: position.line,
      character: position.character,
      ...shown,
      ...(result.to && !result.error
        ? { command: { id: "bumpscan.checkOne", args: [`${result.name}@${result.to}`, options.cwd] } }
        : {}),
    });
  }
  return lenses;
}

/**
 * Which scanned project a package.json belongs to: its own folder, or the closest folder
 * above it that was scanned (a monorepo root covers its workspace packages).
 */
export function closestProject(folder: string, scanned: Iterable<string>): string | undefined {
  const normalise = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const target = normalise(folder);
  let best: string | undefined;
  for (const candidate of scanned) {
    const root = normalise(candidate);
    const inside = target === root || target.startsWith(`${root}/`);
    if (inside && (!best || root.length > normalise(best).length)) best = candidate;
  }
  return best;
}
