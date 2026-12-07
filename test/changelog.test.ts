import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { breakingEntries, findChangelog, mentions, plainText } from "../src/core/changelog.js";
import { matchChangelog, type Usage } from "../src/index.js";

/** axios: releases and their subsections share the `##` level. */
const AXIOS = `# Changelog

## v1.21.0 — October 21, 2026

This release adds response timing and changes how header defaults are recognized.

## ⚠️ Breaking Changes & Deprecations

* **Header Defaults:** Only plain objects and compatible \`AxiosHeaders\` instances are treated as defaults. (**[#11156](https://github.com/axios/axios/pull/11156)**)

## 🚀 New Features

* **Timing:** responses now carry timing data. (**[#11000](https://github.com/axios/axios/pull/11000)**)

## v1.20.0 — September 2, 2026

## 🐛 Bug Fixes

* Fixed a BREAKING regression in \`transformRequest\` handling.

## v1.19.0 — July 22, 2026

## ⚠️ Breaking Changes

* The old \`CancelToken\` default was removed.
`;

/** date-fns: Keep a Changelog, with **BREAKING** marked inside "Changed". */
const DATE_FNS = `# Change Log

## v4.0.0 - 2024-09-16

Another great news is that there aren't many breaking changes in this release.

### Added

- Added time zones support via [\`@date-fns/tz\`](https://github.com/date-fns/tz)'s \`TZDate\` class.

### Changed

- The function arguments now can be of different types.

  \`\`\`ts
  // ## 9.9.9 is not a heading inside a code block
  clamp(Date.now(), { start, end });
  \`\`\`

- **BREAKING**: The package now is ESM-first. The CommonJS is still supported.

### Removed

- Removed the \`toDate\` string overload.

## v3.6.0 - 2024-03-18

### Changed

- **BREAKING**: something older that you already have.
`;

/** release-please / conventional-changelog. */
const RELEASE_PLEASE = `# Changelog

## [3.0.0](https://github.com/acme/lib/compare/v2.1.0...v3.0.0) (2025-01-10)


### ⚠ BREAKING CHANGES

* **client:** \`createClient()\` no longer accepts a string URL ([a1b2c3d](https://github.com/acme/lib/commit/a1b2c3d))
* drop support for Node 16
* fix: commit title pasted from the commit body
* feat(api)!: \`connect()\` is now async

### Features

* **client:** add retries ([e4f5a6b](https://github.com/acme/lib/commit/e4f5a6b))

## [2.1.0](https://github.com/acme/lib/compare/v2.0.0...v2.1.0) (2024-12-01)

### Features

* add \`onRetry\` hook
`;

/** changesets (react-router): a nested ⚠️ line marks its parent entry as breaking. */
const CHANGESETS = `# \`router\`

## 7.15.0

### Minor Changes

- Stabilize the \`unstable_middleware\` API as \`middleware\` (#123)
  - ⚠️ This is a breaking change if you have already opted into the unstable version

- Add a new \`useThing()\` hook

### Patch Changes

- This is not a breaking change, just a fix
- Non-breaking change to logging

## 7.14.0

### Major Changes

- Remove \`json()\` helper; return plain objects instead
`;

describe("breakingEntries", () => {
  it("reads release and breaking headings at the same level (axios)", () => {
    expect(breakingEntries(AXIOS, "1.18.0", "1.21.0")).toEqual([
      { version: "1.19.0", text: "The old `CancelToken` default was removed." },
      { version: "1.20.0", text: "Fixed a BREAKING regression in `transformRequest` handling." },
      {
        version: "1.21.0",
        text: "Header Defaults: Only plain objects and compatible `AxiosHeaders` instances are treated as defaults.",
      },
    ]);
  });

  it("only takes the versions after yours, up to the target", () => {
    expect(breakingEntries(AXIOS, "1.19.0", "1.20.0").map((e) => e.version)).toEqual(["1.20.0"]);
    expect(breakingEntries(AXIOS, "1.21.0", "1.21.0")).toEqual([]);
  });

  it("finds **BREAKING** entries and Removed sections, and skips code blocks (Keep a Changelog)", () => {
    expect(breakingEntries(DATE_FNS, "3.6.0", "4.0.0")).toEqual([
      { version: "4.0.0", text: "The package now is ESM-first. The CommonJS is still supported." },
      { version: "4.0.0", text: "Removed the `toDate` string overload." },
    ]);
  });

  it("reads release-please changelogs and drops commit links", () => {
    expect(breakingEntries(RELEASE_PLEASE, "2.1.0", "3.0.0")).toEqual([
      { version: "3.0.0", text: "client: `createClient()` no longer accepts a string URL" },
      { version: "3.0.0", text: "drop support for Node 16" },
      { version: "3.0.0", text: "feat(api)!: `connect()` is now async" },
    ]);
  });

  it("reads changesets, including a nested breaking note, and ignores 'not a breaking change'", () => {
    expect(breakingEntries(CHANGESETS, "7.13.0", "7.15.0")).toEqual([
      { version: "7.14.0", text: "Remove `json()` helper; return plain objects instead" },
      { version: "7.15.0", text: "Stabilize the `unstable_middleware` API as `middleware`" },
    ]);
  });

  it("skips pre-releases unless you upgrade to one", () => {
    const text = `## 2.0.0\n\n- BREAKING: final\n\n## 2.0.0-beta.1\n\n- BREAKING: beta\n`;
    expect(breakingEntries(text, "1.0.0", "2.0.0").map((e) => e.text)).toEqual(["final"]);
    expect(breakingEntries(text, "1.0.0", "2.0.0-beta.1").map((e) => e.text)).toEqual(["beta"]);
  });

  it("returns nothing for a changelog with no version headings", () => {
    expect(breakingEntries("# Notes\n\n- BREAKING: something", "1.0.0", "2.0.0")).toEqual([]);
  });

  it("shortens very long entries", () => {
    const long = `## 2.0.0\n\n- BREAKING: ${"word ".repeat(200)}\n`;
    const [entry] = breakingEntries(long, "1.0.0", "2.0.0");
    expect(entry!.text.length).toBeLessThanOrEqual(280);
    expect(entry!.text.endsWith("…")).toBe(true);
  });
});

describe("plainText", () => {
  it("removes links, bold and trailing references", () => {
    expect(plainText("Removed Webpack #4596")).toBe("Removed Webpack");
    expect(plainText("**api:** use [`fetch`](https://x) now ([#12](https://x), [abc1234](https://y))")).toBe(
      "api: use `fetch` now",
    );
  });
});

describe("mentions", () => {
  it("matches names written as code", () => {
    expect(mentions("The `timeout` option is now per retry", "timeout")).toBe(true);
    expect(mentions("Calling create() twice now throws", "create")).toBe(true);
    expect(mentions("axios.defaults is frozen", "defaults")).toBe(true);
  });

  it("matches distinctive names written as plain words", () => {
    expect(mentions("CanceledError now extends AxiosError", "CanceledError")).toBe(true);
    expect(mentions("Use sendFile for files", "sendFile")).toBe(true);
  });

  it("ignores ordinary words and names that are too common", () => {
    expect(mentions("Requests no longer time out after a timeout of 0", "timeout")).toBe(false);
    expect(mentions("Calling `get()` changed", "get")).toBe(false);
    expect(mentions("The `(module)` export changed", "(module)")).toBe(false);
    expect(mentions("`createClient()` changed", "create")).toBe(false);
  });
});

describe("matchChangelog", () => {
  const usage = (p: string, line: number): Usage => ({ path: p, file: "/repo/src/a.ts", line, column: 1, code: "" });

  it("attaches the uses an entry talks about and puts those entries first", () => {
    const notes = matchChangelog(
      [
        { version: "1.20.0", text: "Dropped Node 16" },
        { version: "1.21.0", text: "The `timeout` option is now per retry" },
      ],
      [usage("AxiosRequestConfig.timeout", 3), usage("AxiosStatic.create", 4), usage("AxiosRequestConfig.timeout", 9)],
    );
    expect(notes.map((n) => [n.version, n.mentions, n.usages.map((u) => u.line)])).toEqual([
      ["1.21.0", ["timeout"], [3, 9]],
      ["1.20.0", [], []],
    ]);
  });
});

describe("findChangelog", () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("finds CHANGELOG.md, History.md or CHANGES.md in any case", async () => {
    for (const name of ["CHANGELOG.md", "History.md", "changes.md"]) {
      const dir = await mkdtemp(path.join(os.tmpdir(), "bumpscan-changelog-"));
      dirs.push(dir);
      await writeFile(path.join(dir, name), "# x");
      expect(await findChangelog(dir)).toBe(path.join(dir, name));
    }
  });

  it("returns nothing when the package ships no changelog", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bumpscan-changelog-"));
    dirs.push(dir);
    await writeFile(path.join(dir, "README.md"), "# x");
    expect(await findChangelog(dir)).toBeUndefined();
  });
});

describe("markdownReport and the changelog", async () => {
  const { markdownReport } = await import("../src/core/markdown.js");
  const base = {
    from: { name: "axios", version: "1.18.0", dir: "", types: undefined },
    to: { name: "axios", version: "1.21.0", dir: "", types: undefined },
    changes: [],
    hits: [],
    unusedChanges: [],
    filesScanned: 2,
  };

  it("adds the entries, with where they are used, even when no API change is yours", () => {
    const text = markdownReport(
      {
        ...base,
        changelog: [
          {
            version: "1.21.0",
            text: "The `timeout` option is now per retry",
            mentions: ["timeout"],
            usages: [{ path: "Config.timeout", file: "/repo/src/a.ts", line: 3, column: 1, code: "" }],
          },
        ],
      } as never,
      "/repo",
    );
    expect(text).toContain("✅");
    expect(text).toContain("📝 From the changelog (1)");
    expect(text).toContain("- **1.21.0** The `timeout` option is now per retry — used in `src/a.ts:3`");
  });

  it("adds nothing when there are no entries", () => {
    expect(markdownReport({ ...base, changelog: [] } as never)).not.toContain("changelog");
  });
});
