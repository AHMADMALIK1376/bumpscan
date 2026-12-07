import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";

/**
 * Behavior changes the type files can't show (a new default, a different error, a unit
 * that changed) are usually written down in the changelog. This reads the entries marked
 * as breaking for the versions between the one you use and the one you upgrade to.
 * Plain text matching only: no AI, no network.
 */

/** One breaking entry from the changelog. */
export interface ChangelogEntry {
  /** The release it was listed under, e.g. `1.21.0`. */
  version: string;
  /** The entry as one line of plain text, without markdown. */
  text: string;
}

const CHANGELOG_NAMES = ["changelog.md", "history.md", "changes.md", "changelog", "history", "changes"];

/** The package's changelog file, if it ships one. */
export async function findChangelog(dir: string): Promise<string | undefined> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return undefined;
  }
  for (const wanted of CHANGELOG_NAMES) {
    const match = files.find((file) => file.toLowerCase() === wanted);
    if (match) return path.join(dir, match);
  }
  return undefined;
}

/**
 * `## [2.0.0](https://…) (2024-01-01)`, `## v1.21.0 — October 21, 2026`, `# 3.0.0`,
 * `## Version 2.1.0`, `## 4.0.0 / 2024-09-16`: the version comes first in the heading.
 */
const VERSION_HEADING = /^(?:version\s+|release\s+)?\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/i;

/** Subsection headings whose entries are all breaking. */
const BREAKING_HEADING = /breaking|\bremoved\b|\bremovals?\b|major changes/i;

/**
 * A single entry that says it is breaking, wherever it is listed: a shouted BREAKING, or
 * "breaking change" that is not negated ("non-breaking change", "not a breaking change").
 */
function saysBreaking(text: string): boolean {
  return /(?<![\w-])BREAKING\b/.test(text) || /(?<!non-|not a |no )\bbreaking changes?\b/i.test(text);
}

/** `feat: …`, `fix(core): …`; a `!` before the colon means breaking and is kept. */
const COMMIT_TITLE = /^(?:feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert)(?:\([^)]*\))?:/i;

interface Block {
  version: string;
  breakingSection: boolean;
  lines: string[];
}

const BULLET = /^(\s*)(?:[-*+]|\d+[.)])\s+/;

/** Markdown to one line of plain text. */
export function plainText(markdown: string): string {
  return (
    markdown
      // [text](url) → text, also nested in bold: **[#123](url)** → **#123**
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__/g, "")
      // Trailing references: (#123), (abc1234), (#123, #456), by @someone
      .replace(/\(\s*(?:#\d+|[0-9a-f]{7,40})(?:\s*,\s*(?:#\d+|[0-9a-f]{7,40}))*\s*\)/gi, "")
      .replace(/^\s*(?:BREAKING(?: CHANGES?)?|Breaking(?: changes?)?)\s*[:-]\s*/, "")
      .replace(/\s+/g, " ")
      .trim()
      // Trailing bare references: "Removed Webpack #4596"
      .replace(/(?:\s+#\d+)+$/, "")
      .replace(/[\s,;]+$/, "")
  );
}

const MAX_LENGTH = 280;

function shorten(text: string): string {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1).trimEnd()}…` : text;
}

/**
 * Splits the changelog into entries. Any heading that starts with a version opens a new
 * release (packages put releases at `#`, `##` or `###`, and some put their subsections at
 * the same level), and any other heading is a subsection of the release above it.
 */
function blocks(text: string): Block[] {
  const result: Block[] = [];
  let version: string | undefined;
  let breakingSection = false;
  let inFence = false;

  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const title = heading[1]!.replace(/<[^>]+>/g, "").trim();
      const match = VERSION_HEADING.exec(title);
      if (match && semver.valid(match[1]!)) {
        version = semver.valid(match[1]!)!;
        breakingSection = false;
      } else {
        breakingSection = BREAKING_HEADING.test(title);
      }
      continue;
    }
    if (!version) continue;

    // A top-level bullet starts a new entry; deeper bullets and wrapped lines belong to it.
    const bullet = BULLET.exec(line);
    if (bullet && bullet[1]!.length <= 1) {
      result.push({ version, breakingSection, lines: [line.replace(BULLET, "")] });
    } else if (line.trim() && result.length && result.at(-1)!.version === version && /^\s/.test(line)) {
      result.at(-1)!.lines.push(line);
    } else if (!line.trim() && result.length) {
      // A blank line ends the entry's first paragraph; nested bullets may still follow.
      result.at(-1)!.lines.push("");
    } else if (line.trim() && result.length && result.at(-1)!.version === version) {
      // An unindented paragraph between bullets: not part of any entry.
      result.push({ version, breakingSection: false, lines: [] });
    }
  }
  return result.filter((block) => block.lines.length);
}

/** The entry's first paragraph, which says what changed; the rest is usually examples. */
function summary(lines: string[]): string {
  const first: string[] = [];
  for (const line of lines) {
    if (!line.trim() || (first.length && BULLET.test(line))) break;
    first.push(line);
  }
  return plainText(first.join(" "));
}

/**
 * The breaking entries listed for versions after `from`, up to and including `to`.
 * Pre-releases are skipped unless you are upgrading to one: their changes are repeated in
 * the final release.
 */
export function breakingEntries(changelog: string, from: string, to: string): ChangelogEntry[] {
  const includePrereleases = !!semver.prerelease(to);
  const seen = new Set<string>();
  const entries: ChangelogEntry[] = [];

  for (const block of blocks(changelog)) {
    if (!semver.gt(block.version, from) || !semver.lte(block.version, to)) continue;
    if (!includePrereleases && semver.prerelease(block.version)) continue;
    // A nested "⚠️ This is a breaking change" line makes its parent entry breaking too.
    if (!block.breakingSection && !saysBreaking(block.lines.join("\n"))) continue;

    const text = summary(block.lines);
    if (!text || seen.has(text)) continue;
    // Release notes generated from commits sometimes paste the commit titles ("feat: …",
    // "fix: …") under BREAKING CHANGES. Those are not the breaking change itself.
    if (block.breakingSection && COMMIT_TITLE.test(text) && !saysBreaking(text)) continue;
    seen.add(text);
    entries.push({ version: block.version, text: shorten(text) });
  }

  // Oldest first, the order you meet them in when upgrading step by step.
  return entries.sort((a, b) => semver.compare(a.version, b.version));
}

/** Reads the changelog the new version ships, if any, and returns its breaking entries. */
export async function readBreakingEntries(dir: string, from: string, to: string): Promise<ChangelogEntry[]> {
  const file = await findChangelog(dir);
  if (!file) return [];
  try {
    return breakingEntries((await readFile(file, "utf8")).replace(/^﻿/, ""), from, to);
  } catch {
    // An unreadable changelog is not a reason to fail the scan.
    return [];
  }
}

/** Names that say nothing on their own and would match half of any changelog. */
const TOO_COMMON = new Set(["(module)", "(call)", "constructor", "default", "get", "set", "use", "on", "off", "data", "type"]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the entry talks about this name. It must look like code: inside backticks,
 * called (`name(`), or reached through a dot (`.name`). Names with an inner capital or an
 * underscore (`sendFile`, `CanceledError`) are distinctive enough to count as plain words.
 */
export function mentions(markdownOrText: string, name: string): boolean {
  if (TOO_COMMON.has(name) || name.length < 3) return false;
  const word = escape(name);
  const asCode = new RegExp(`\`[^\`]*\\b${word}\\b[^\`]*\``);
  const called = new RegExp(`(?:^|[^\\w$.])${word}\\s*\\(`);
  const member = new RegExp(`\\.${word}\\b`);
  if (asCode.test(markdownOrText) || called.test(markdownOrText) || member.test(markdownOrText)) return true;
  const distinctive = /[a-z][A-Z]|_|^[A-Z][a-z]+[A-Z]/.test(name) && name.length >= 5;
  return distinctive && new RegExp(`(?<![\\w$])${word}(?![\\w$])`).test(markdownOrText);
}
