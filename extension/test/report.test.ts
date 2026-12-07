import { describe, expect, it } from "vitest";
import {
  dependencyItems,
  highlight,
  lastSegment,
  positionAt,
  projectWideChanges,
  shiftProblems,
  summarise,
  toProblems,
  hoverMarkdown,
  npmUrl,
  type Problem,
  type ScanResult,
} from "../src/report.js";

function scan(partial: Partial<ScanResult> = {}): ScanResult {
  return {
    from: { name: "express", version: "4.22.3" },
    to: { name: "express", version: "5.2.1" },
    hits: [],
    unusedChanges: [],
    filesScanned: 12,
    ...partial,
  };
}

const removedParam = {
  change: {
    path: "Request.param",
    severity: "breaking" as const,
    message: "method was removed",
    fix: "maybe use params",
  },
  usages: [{ file: "/repo/src/server.ts", line: 8, column: 14, code: 'const id = req.param("id");' }],
};

describe("highlight", () => {
  const line = 'const id = req.param("id");';

  it("marks the name, not the whole expression", () => {
    expect(highlight(line, 12, "param")).toEqual([15, 20]);
    expect(line.slice(15, 20)).toBe("param");
  });

  it("finds a name that sits before the reported column", () => {
    expect(highlight(line, 25, "param")).toEqual([15, 20]);
  });

  it("falls back to the rest of the line when the name is not there", () => {
    const [start, end] = highlight("await client.send();", 7, "missing");
    expect(start).toBe(6);
    expect(end).toBeGreaterThan(start);
  });

  it("never returns an empty range", () => {
    const [start, end] = highlight("", 1, "gone");
    expect(end).toBeGreaterThan(start);
  });
});

describe("lastSegment", () => {
  it("takes the member name", () => {
    expect(lastSegment("Request.param")).toBe("param");
    expect(lastSegment("Level")).toBe("Level");
  });
});

describe("positionAt", () => {
  it("counts lines and characters the way the editor does, CRLF included", () => {
    const text = "import a from 'a';\r\nconst b = a.old();\n";
    const offset = text.indexOf("old");
    expect(positionAt(text, offset)).toEqual({ line: 1, character: 12 });
    expect(positionAt(text, 0)).toEqual({ line: 0, character: 0 });
  });
});

describe("toProblems", () => {
  // Line 8 of the file, as in the usage above.
  const serverFile = `${"\n".repeat(7)}const id = req.param("id");\n`;
  const lineTextOf = () => serverFile;

  it("makes one problem per usage, with the fix in the message", () => {
    const problems = toProblems(scan({ hits: [removedParam] }), lineTextOf);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ file: "/repo/src/server.ts", line: 7, severity: "error" });
    expect(problems[0]!.message).toContain("method was removed");
    expect(problems[0]!.message).toContain("Fix: maybe use params");
    expect(problems[0]!.message).toContain("4.22.3 → 5.2.1");
  });

  it("marks risky changes as warnings, and can leave them out", () => {
    const risky = {
      change: { path: "Express.listen", severity: "maybe" as const, message: "types changed" },
      usages: [{ file: "/repo/src/server.ts", line: 8, column: 1, code: "app.listen(3000);" }],
    };
    expect(toProblems(scan({ hits: [risky] }), lineTextOf)[0]?.severity).toBe("warning");
    expect(toProblems(scan({ hits: [risky] }), lineTextOf, false)).toEqual([]);
  });

  it("marks deprecated uses as struck-through hints, even when risky ones are left out", () => {
    const deprecated = {
      change: { path: "Express.listen", severity: "deprecated" as const, message: "is now deprecated", fix: "Use serve" },
      usages: [{ file: "/repo/src/server.ts", line: 8, column: 1, code: "app.listen(3000);" }],
    };
    expect(toProblems(scan({ hits: [deprecated] }), lineTextOf)[0]).toMatchObject({ severity: "hint", deprecated: true });
    expect(toProblems(scan({ hits: [deprecated] }), lineTextOf, false)).toHaveLength(1);
  });

  it("marks the uses a changelog entry talks about as information", () => {
    const withNotes = {
      ...scan({ hits: [] }),
      changelog: [
        {
          version: "5.1.0",
          text: "`listen()` now returns a promise",
          mentions: ["listen"],
          usages: [{ path: "Express.listen", file: "/repo/src/server.ts", line: 8, column: 1, code: "app.listen(3000);" }],
        },
        { version: "5.0.0", text: "Dropped Node 16", mentions: [], usages: [] },
      ],
    };
    const problems = toProblems(withNotes, lineTextOf);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ severity: "info", line: 7 });
    expect(problems[0]!.message).toContain("5.1.0 changelog: `listen()` now returns a promise");
  });

  it("ignores safe changes", () => {
    const safe = {
      change: { path: "Express.new", severity: "safe" as const, message: "new method" },
      usages: [{ file: "/repo/a.ts", line: 1, column: 1, code: "" }],
    };
    expect(toProblems(scan({ hits: [safe] }), lineTextOf)).toEqual([]);
  });

  it("marks the name the CLI matched, even when it appears earlier on the line", () => {
    // `Level` is in the import too; the name range says which one this usage is.
    const text = 'import chalk, { Level } from "chalk";\nconst level: Level = Level.None;\n';
    const offset = text.lastIndexOf("Level");
    const hit = {
      change: { path: "Level", severity: "breaking" as const, message: "renamed to ColorSupportLevel", renamedTo: "ColorSupportLevel" },
      usages: [{ file: "/repo/a.ts", line: 2, column: 22, code: "", nameRange: [offset, offset + 5] as [number, number] }],
    };
    const [problem] = toProblems(scan({ hits: [hit] }), () => text);
    expect(problem).toMatchObject({ line: 1, startColumn: 21, endColumn: 26 });
    expect(problem!.rename).toEqual({ from: "Level", to: "ColorSupportLevel" });
  });

  it("does not count a byte-order mark, as the editor does not show one", () => {
    const text = '﻿import { Level } from "chalk";\n';
    const offset = text.indexOf("Level") - 1;
    const hit = {
      change: { path: "Level", severity: "breaking" as const, message: "renamed", renamedTo: "ColorSupportLevel" },
      usages: [{ file: "/repo/a.ts", line: 1, column: 10, code: "", nameRange: [offset, offset + 5] as [number, number] }],
    };
    const [problem] = toProblems(scan({ hits: [hit] }), () => text);
    expect(problem).toMatchObject({ line: 0, startColumn: 9, endColumn: 14, rename: { from: "Level" } });
  });

  it("offers no rename when the marked text is not the old name", () => {
    // `import { Level as L }`: the usage is `L`, and renaming it would break the alias.
    const text = "const x: L = 1;\n";
    const hit = {
      change: { path: "Level", severity: "breaking" as const, message: "renamed", renamedTo: "ColorSupportLevel" },
      usages: [{ file: "/repo/a.ts", line: 1, column: 10, code: "", nameRange: [9, 10] as [number, number] }],
    };
    const [problem] = toProblems(scan({ hits: [hit] }), () => text);
    expect(problem!.rename).toBeUndefined();
  });

  it("falls back to searching the line when the name range does not fit the file", () => {
    const hit = {
      change: removedParam.change,
      usages: [{ ...removedParam.usages[0]!, nameRange: [5000, 5005] as [number, number] }],
    };
    expect(toProblems(scan({ hits: [hit] }), lineTextOf)[0]).toMatchObject({ line: 7, startColumn: 15, endColumn: 20 });
  });
});

describe("hoverMarkdown", () => {
  const lineTextOf = () => `${"\n".repeat(7)}const id = req.param("id");\n`;
  it("shows what changed, the old and new type, the fix and a link to every use", () => {
    const risky = {
      change: {
        path: "AxiosRequestConfig.timeout",
        severity: "maybe" as const,
        message: "type changed",
        before: "number",
        after: "Milliseconds",
        fix: "make sure your value still fits Milliseconds",
      },
      usages: [{ file: "/repo/src/server.ts", line: 8, column: 1, code: "timeout: 5000" }],
    };
    const [problem] = toProblems(scan({ hits: [risky] }), lineTextOf);
    expect(problem).toMatchObject({ packageName: "express", toVersion: "5.2.1", code: "timeout: 5000" });

    const text = hoverMarkdown(problem!, 3);
    expect(text).toContain("**bumpscan** · [express 4.22.3 → 5.2.1](https://www.npmjs.com/package/express/v/5.2.1)");
    expect(text).toContain("$(warning) `AxiosRequestConfig.timeout` type changed");
    expect(text).toContain("```ts\n// before\nnumber\n// after\nMilliseconds\n```");
    expect(text).toContain("$(lightbulb) make sure your value still fits Milliseconds");
    const link = /\[Show every use \(3\)\]\(command:bumpscan\.showUses\?(.+)\)/.exec(text);
    expect(JSON.parse(decodeURIComponent(link![1]!))).toEqual([problem!.key]);
  });

  it("leaves out the link when there is only one use", () => {
    const [problem] = toProblems(scan({ hits: [removedParam] }), lineTextOf);
    expect(hoverMarkdown(problem!, 1)).not.toContain("Show every use");
  });

  it("gives every use of one change the same key, and different changes different keys", () => {
    const two = { ...removedParam, usages: [removedParam.usages[0]!, { ...removedParam.usages[0]!, line: 9 }] };
    const other = { change: { ...removedParam.change, path: "Response.sendfile" }, usages: removedParam.usages };
    const keys = toProblems(scan({ hits: [two, other] }), lineTextOf).map((p) => p.key);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("npmUrl", () => {
  it("links to the exact version, scoped packages too", () => {
    expect(npmUrl("@tanstack/query", "5.0.0")).toBe("https://www.npmjs.com/package/@tanstack/query/v/5.0.0");
  });
});

describe("shiftProblems", () => {
  const at = (line: number): Problem => ({
    file: "/a.ts",
    line,
    startColumn: 0,
    endColumn: 1,
    severity: "error",
    message: `line ${line}`,
    packageName: "demo",
    toVersion: "2.0.0",
    upgrade: "demo 1.0.0 → 2.0.0",
    key: "demo@2.0.0|change:a",
    details: { title: "a", message: "was removed" },
    code: "",
  });

  it("drops the mark on a line that was edited and leaves the rest", () => {
    const after = shiftProblems([at(1), at(5), at(9)], [{ startLine: 5, endLine: 5, newLines: 0 }]);
    expect(after.map((p) => p.line)).toEqual([1, 9]);
  });

  it("moves marks below an edit that added or removed lines", () => {
    expect(shiftProblems([at(1), at(9)], [{ startLine: 3, endLine: 3, newLines: 2 }]).map((p) => p.line)).toEqual([1, 11]);
    expect(shiftProblems([at(1), at(9)], [{ startLine: 3, endLine: 6, newLines: 0 }]).map((p) => p.line)).toEqual([1, 6]);
  });

  it("applies several edits from one change as if they happened together", () => {
    // Two lines inserted at line 2 and one at line 7, both measured before either happened.
    const after = shiftProblems(
      [at(0), at(4), at(10)],
      [
        { startLine: 2, endLine: 2, newLines: 2 },
        { startLine: 7, endLine: 7, newLines: 1 },
      ],
    );
    expect(after.map((p) => p.line)).toEqual([0, 6, 13]);
  });
});

describe("projectWideChanges", () => {
  it("picks out the changes that belong to no line", () => {
    const wide = {
      change: { path: "(package)", severity: "breaking" as const, message: "is now ESM-only" },
      usages: [],
    };
    expect(projectWideChanges(scan({ hits: [wide, removedParam] }))).toHaveLength(1);
  });
});

describe("summarise", () => {
  it("says plainly when nothing is affected", () => {
    expect(summarise(scan())).toContain("nothing in your code is affected");
  });

  it("counts what was found", () => {
    expect(summarise(scan({ hits: [removedParam] }))).toContain("1 breaking, 0 risky");
  });
});

describe("dependencyItems", () => {
  it("puts the worst first and hides up-to-date packages", () => {
    const items = dependencyItems({
      filesScanned: 5,
      results: [
        { name: "safe-one", from: "1.0.0", to: "2.0.0", breaking: 0, risky: 0 },
        { name: "up-to-date", from: "3.0.0", to: "3.0.0", breaking: 0, risky: 0 },
        { name: "risky-one", from: "1.0.0", to: "2.0.0", breaking: 0, risky: 3 },
        { name: "bad-one", from: "1.0.0", to: "2.0.0", breaking: 2, risky: 1 },
      ],
    });
    expect(items.map((item) => item.name)).toEqual(["bad-one", "risky-one", "safe-one"]);
    expect(items[0]!.detail).toContain("2 breaking");
  });

  it("explains a dependency that could not be checked", () => {
    const items = dependencyItems({
      filesScanned: 1,
      results: [{ name: "odd", from: "1.0.0", to: "2.0.0", breaking: 0, risky: 0, error: "no types" }],
    });
    expect(items[0]!.detail).toContain("could not check: no types");
  });

  it("lists a failed dependency the way the CLI reports it, with no versions, last", () => {
    const items = dependencyItems({
      filesScanned: 1,
      results: [
        { name: "private-pkg", breaking: 0, risky: 0, error: "404 Not Found" },
        { name: "up-to-date", from: "3.0.0", to: "3.0.0", breaking: 0, risky: 0 },
        { name: "old-one", from: "1.0.0", to: "2.0.0", breaking: 0, risky: 0 },
      ],
    });
    expect(items.map((item) => item.name)).toEqual(["old-one", "private-pkg"]);
    expect(items[1]!.label).toContain("$(question)");
  });
});

describe("summarise, same version", () => {
  it("says you are already on it rather than that nothing is affected", () => {
    expect(summarise(scan({ to: { name: "express", version: "4.22.3" } }))).toContain("already on this version");
  });
});
