/**
 * Turning bumpscan's JSON into things the editor can show.
 * Nothing here imports `vscode`, so it can be tested on its own.
 */

export interface Usage {
  /** Path into the package API, e.g. `AxiosRequestConfig.timeout`. */
  path?: string;
  file: string;
  /** 1-based, as the CLI reports it. */
  line: number;
  /** 1-based. */
  column: number;
  code: string;
  /** Offsets of just the name in the file (without a byte-order mark). Absent when renaming is unsafe. */
  nameRange?: [start: number, end: number];
}

export interface Change {
  path: string;
  severity: "breaking" | "maybe" | "deprecated" | "safe";
  message: string;
  /** The old and new type, when the type changed. */
  before?: string;
  after?: string;
  fix?: string;
  /** The new name, when this is a plain rename. */
  renamedTo?: string;
}

export interface Hit {
  change: Change;
  usages: Usage[];
}

/** A breaking entry from the package's changelog, with the uses it talks about. */
export interface ChangelogNote {
  version: string;
  text: string;
  mentions: string[];
  usages: Usage[];
}

export interface ScanResult {
  from: { name: string; version: string };
  to: { name: string; version: string };
  hits: Hit[];
  unusedChanges: unknown[];
  /** Absent from CLIs older than 0.3. */
  changelog?: ChangelogNote[];
  filesScanned: number;
  typesMissingIn?: string;
}

export interface DependencyResult {
  name: string;
  from?: string;
  to?: string;
  breaking: number;
  risky: number;
  /** Absent from CLIs older than 0.3. */
  deprecated?: number;
  error?: string;
}

export interface ProjectScan {
  results: DependencyResult[];
  filesScanned: number;
}

export interface Problem {
  file: string;
  /** 0-based, ready for the editor. */
  line: number;
  startColumn: number;
  endColumn: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  /** Drawn struck through: the code still works, but the API is marked for removal. */
  deprecated?: boolean;
  /** The package and the version the upgrade goes to, for the link to npm. */
  packageName: string;
  toVersion: string;
  /** `axios 1.7.9 → 2.0.0`. */
  upgrade: string;
  /** The same for every use of one change, so "Show every use" can find them all. */
  key: string;
  /** What changed, for the hover. */
  details: { title: string; message: string; before?: string; after?: string; fix?: string };
  /** The line of code, trimmed, as the CLI read it. */
  code: string;
  /** Set when the marked text can simply be renamed, which the Quick Fix offers. */
  rename?: { from: string; to: string };
}

/** `Request.param` → `param`, so the name can be found in the line of code. */
export function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1);
}

/**
 * The part of the line to underline. The CLI gives a 1-based column for the start of
 * the expression; the name itself is what people want to see marked.
 */
export function highlight(lineText: string, column: number, name: string): [start: number, end: number] {
  const from = Math.max(0, column - 1);
  const at = lineText.indexOf(name, from);
  if (at !== -1) return [at, at + name.length];

  // The name may sit before the reported column (e.g. a chain), so try the whole line.
  const anywhere = lineText.indexOf(name);
  if (anywhere !== -1) return [anywhere, anywhere + name.length];

  // Nothing matched: underline from the column to the end of the line.
  return [from, Math.max(from + 1, lineText.trimEnd().length)];
}

/** Line and character of an offset, counted the way the editor counts them. */
export function positionAt(text: string, offset: number): { line: number; character: number } {
  const before = text.slice(0, offset);
  const line = before.split("\n").length - 1;
  return { line, character: offset - (before.lastIndexOf("\n") + 1) };
}

/** The editor never shows a byte-order mark, and the CLI's offsets don't count one. */
export function withoutBom(text: string): string {
  return text.replace(/^﻿/, "");
}

export function problemMessage(scan: ScanResult, change: Change): string {
  const upgrade = `${scan.to.name} ${scan.from.version} → ${scan.to.version}`;
  const fix = change.fix ? `\nFix: ${change.fix}` : "";
  return `${change.path}: ${change.message} (${upgrade})${fix}`;
}

/** What every problem from one scan shares. */
function common(scan: ScanResult, key: string, usage: Usage) {
  return {
    packageName: scan.to.name,
    toVersion: scan.to.version,
    upgrade: `${scan.to.name} ${scan.from.version} → ${scan.to.version}`,
    key: `${scan.to.name}@${scan.to.version}|${key}`,
    code: usage.code,
  };
}

/** Where to draw one usage: the exact name the CLI matched, or the best guess from the line. */
function place(usage: Usage, text: string, name: string) {
  if (usage.nameRange) {
    const [start, end] = usage.nameRange;
    if (start >= 0 && end > start && end <= text.length && !text.slice(start, end).includes("\n")) {
      const { line, character } = positionAt(text, start);
      return { line, startColumn: character, endColumn: character + (end - start), exact: text.slice(start, end) };
    }
  }
  const lineText = text.split(/\r?\n/)[usage.line - 1] ?? "";
  const [startColumn, endColumn] = highlight(lineText, usage.column, name);
  return { line: usage.line - 1, startColumn, endColumn, exact: undefined };
}

/**
 * One problem per place in the code, ready to be drawn in the editor.
 * `textOf` gives a file's text as the CLI read it.
 */
export function toProblems(scan: ScanResult, textOf: (file: string) => string, includeRisky = true): Problem[] {
  const problems: Problem[] = [];

  for (const hit of scan.hits) {
    if (hit.change.severity === "safe") continue;
    if (hit.change.severity === "maybe" && !includeRisky) continue;

    const name = lastSegment(hit.change.path);
    for (const usage of hit.usages) {
      const spot = place(usage, withoutBom(textOf(usage.file)), name);
      const to = hit.change.renamedTo;
      const { path, message, before, after, fix } = hit.change;
      problems.push({
        ...common(scan, `change:${path}`, usage),
        file: usage.file,
        line: spot.line,
        startColumn: spot.startColumn,
        endColumn: spot.endColumn,
        severity: hit.change.severity === "breaking" ? "error" : hit.change.severity === "maybe" ? "warning" : "hint",
        ...(hit.change.severity === "deprecated" ? { deprecated: true } : {}),
        details: { title: path, message, before, after, fix },
        message: problemMessage(scan, hit.change),
        // Only offered when the marked text is exactly the old name, as `--fix` does.
        ...(to && spot.exact === name ? { rename: { from: name, to } } : {}),
      });
    }
  }

  // Changelog entries that mention something this line uses: a behavior change the types can't show.
  for (const note of scan.changelog ?? []) {
    for (const usage of note.usages) {
      const segments = (usage.path ?? "").split(".");
      const name = note.mentions.find((m) => segments.includes(m)) ?? segments.at(-1) ?? "";
      const spot = place(usage, withoutBom(textOf(usage.file)), name);
      problems.push({
        ...common(scan, `changelog:${note.version}:${note.text}`, usage),
        file: usage.file,
        line: spot.line,
        startColumn: spot.startColumn,
        endColumn: spot.endColumn,
        severity: "info",
        details: { title: `changelog ${note.version}`, message: note.text },
        message: changelogMessage(scan, note),
      });
    }
  }
  return problems;
}

export function changelogMessage(scan: ScanResult, note: ChangelogNote): string {
  return `${scan.to.name} ${note.version} changelog: ${note.text}`;
}

/** One edit to a document, in the editor's 0-based lines. */
export interface LineEdit {
  startLine: number;
  endLine: number;
  /** How many line breaks the new text holds. */
  newLines: number;
}

/**
 * Keeps marks on the right lines while the file is edited. A mark on a line that was
 * edited is dropped (it was most likely just fixed); marks below move with the text.
 */
export function shiftProblems(problems: Problem[], edits: LineEdit[]): Problem[] {
  let result = problems;
  // Bottom up, so every edit's line numbers still mean what they meant before any of them.
  for (const edit of [...edits].sort((a, b) => b.startLine - a.startLine)) {
    const delta = edit.newLines - (edit.endLine - edit.startLine);
    result = result
      .filter((problem) => problem.line < edit.startLine || problem.line > edit.endLine)
      .map((problem) => (problem.line > edit.endLine && delta ? { ...problem, line: problem.line + delta } : problem));
  }
  return result;
}

/** Changes that affect the whole project, e.g. ESM-only or a newer Node. They belong to no line. */
export function projectWideChanges(scan: ScanResult): Change[] {
  return scan.hits.filter((hit) => hit.change.path === "(package)").map((hit) => hit.change);
}

export function summarise(scan: ScanResult): string {
  const count = (severity: Change["severity"]) => scan.hits.filter((h) => h.change.severity === severity).length;
  const breaking = count("breaking");
  const risky = count("maybe");
  const upgrade = `${scan.to.name} ${scan.from.version} → ${scan.to.version}`;
  const files = `${scan.filesScanned} file${scan.filesScanned === 1 ? "" : "s"}`;

  if (scan.from.version === scan.to.version) return `${upgrade}: you are already on this version`;
  if (!breaking && !risky) return `${upgrade}: nothing in your code is affected (${files} scanned)`;
  return `${upgrade}: ${breaking} breaking, ${risky} risky in your code`;
}

/**
 * Lines for the "check every dependency" list, worst first. A dependency that could not
 * be checked has no versions, so it is listed on its own rather than taken for up to date.
 */
export function dependencyItems(scan: ProjectScan): { label: string; detail: string; name: string; to?: string }[] {
  const failed = scan.results.filter((result) => result.error);
  const upgradable = scan.results
    .filter((result) => !result.error && result.from !== result.to)
    .sort((a, b) => b.breaking - a.breaking || b.risky - a.risky);

  return [
    ...upgradable.map((result) => ({
      name: result.name,
      to: result.to,
      label: `${result.breaking ? "$(error)" : result.risky ? "$(warning)" : "$(check)"} ${result.name}`,
      detail: `${result.from} → ${result.to}  ·  ${result.breaking} breaking, ${result.risky} risky`,
    })),
    ...failed.map((result) => ({
      name: result.name,
      to: result.to,
      label: `$(question) ${result.name}`,
      detail: `could not check: ${result.error}`,
    })),
  ];
}

/** The package's page on npm, at the version the upgrade goes to. */
export function npmUrl(name: string, version: string): string {
  return `https://www.npmjs.com/package/${name}/v/${encodeURIComponent(version)}`;
}

/** Backticks inside inline code would end it early. */
function inlineCode(text: string): string {
  const fence = text.includes("`") ? "``" : "`";
  return `${fence}${text.length > 160 ? `${text.slice(0, 159)}…` : text}${fence}`;
}

const ICONS: Record<Problem["severity"], string> = {
  error: "$(error)",
  warning: "$(warning)",
  info: "$(book)",
  hint: "$(history)",
};

/**
 * The hover for a marked name, as Markdown: what changed, the old and new type, the fix,
 * and a link listing every use of the same change. `uses` counts them across the project.
 */
export function hoverMarkdown(problem: Problem, uses: number): string {
  const { title, message, before, after, fix } = problem.details;
  const lines = [
    `**bumpscan** · [${problem.upgrade}](${npmUrl(problem.packageName, problem.toVersion)})`,
    "",
    `${ICONS[problem.severity]} ${problem.key.includes("|changelog:") ? `**${title}**:` : inlineCode(title)} ${message}`,
  ];
  if (before !== undefined && after !== undefined) {
    lines.push("", "```ts", `// before`, before, `// after`, after, "```");
  }
  if (fix) lines.push("", `$(lightbulb) ${fix}`);
  if (uses > 1) {
    const args = encodeURIComponent(JSON.stringify([problem.key]));
    lines.push("", `[Show every use (${uses})](command:bumpscan.showUses?${args})`);
  }
  return lines.join("\n");
}
