import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import { snapshotSource } from "../src/core/api-snapshot.js";
import { compareApi, deprecationText, type ApiChange } from "../src/core/compare-api.js";
import { markdownReport } from "../src/core/markdown.js";
import { findUsages } from "../src/core/scan-code.js";
import type { ScanResult } from "../src/index.js";

function diff(before: string, after: string) {
  return compareApi(snapshotSource(before), snapshotSource(after));
}

const deprecations = (changes: ApiChange[]) => changes.filter((c) => c.severity === "deprecated");

describe("reading @deprecated", () => {
  it("keeps the tag's text on exports, members and variables", () => {
    const api = snapshotSource(`
      /** @deprecated Use Client instead */
      export interface OldClient { a: string }
      export interface Res {
        /** @deprecated Use sendFile. */
        sendfile(path: string): void;
        /** @deprecated */
        legacy?: boolean;
      }
      /** @deprecated use VERSION */
      export declare const version: string;
      export enum Mode {
        /** @deprecated */
        Old,
        New,
      }
    `);
    expect(api.get("OldClient")?.deprecated).toBe("Use Client instead");
    expect(deprecationText(api.get("Res.sendfile")!)).toBe("Use sendFile.");
    expect(api.get("Res.legacy")?.deprecated).toBe("");
    expect(api.get("version")?.deprecated).toBe("use VERSION");
    expect(api.get("Mode.Old")?.deprecated).toBe("");
    expect(api.get("Mode.New")?.deprecated).toBeUndefined();
  });

  it("counts a function only when every overload is deprecated", () => {
    const some = snapshotSource(`
      export declare function get(url: string): void;
      /** @deprecated */
      export declare function get(url: string, retries: number): void;
    `);
    const all = snapshotSource(`
      /** @deprecated Use fetch */
      export declare function get(url: string): void;
      /** @deprecated Use fetch */
      export declare function get(url: string, retries: number): void;
    `);
    expect(deprecationText(some.get("get")!)).toBeUndefined();
    expect(deprecationText(all.get("get")!)).toBe("Use fetch");
  });

  it("leaves entries without the tag free of the key", () => {
    const api = snapshotSource(`export interface A { b: string }`);
    expect("deprecated" in api.get("A.b")!).toBe(false);
  });
});

describe("compareApi and deprecations", () => {
  it("reports something that became deprecated, with the tag text as the fix", () => {
    const changes = diff(
      `export interface Res { sendfile(path: string): void; sendFile(path: string): void }`,
      `export interface Res {
         /** @deprecated Use sendFile instead */
         sendfile(path: string): void;
         sendFile(path: string): void;
       }`,
    );
    expect(deprecations(changes)).toEqual([
      {
        path: "Res.sendfile",
        kind: "deprecated",
        severity: "deprecated",
        message: "is now deprecated",
        fix: "Use sendFile instead",
      },
    ]);
  });

  it("has no fix when the tag has no text", () => {
    const changes = diff(`export declare const a: number;`, `/** @deprecated */\nexport declare const a: number;`);
    expect(deprecations(changes)).toEqual([
      { path: "a", kind: "deprecated", severity: "deprecated", message: "is now deprecated" },
    ]);
  });

  it("does not report what was already deprecated", () => {
    const code = `/** @deprecated */\nexport declare const a: number;`;
    expect(deprecations(diff(code, code))).toEqual([]);
  });

  it("does not report a function where only some overloads became deprecated", () => {
    const changes = diff(
      `export declare function get(url: string): void;\nexport declare function get(url: string, n: number): void;`,
      `export declare function get(url: string): void;\n/** @deprecated */\nexport declare function get(url: string, n: number): void;`,
    );
    expect(deprecations(changes)).toEqual([]);
  });

  it("reports a type change and a deprecation on the same thing separately", () => {
    const changes = diff(`export declare const a: number;`, `/** @deprecated */\nexport declare const a: string;`);
    expect(changes.filter((c) => c.path === "a").map((c) => c.severity)).toEqual(["maybe", "deprecated"]);
  });

  it("sorts deprecations after risky changes and before safe ones", () => {
    const changes = diff(
      `export declare const a: number;\nexport declare const b: number;`,
      `/** @deprecated */\nexport declare const a: number;\nexport declare const b: string;\nexport declare const c: number;`,
    );
    expect(changes.map((c) => c.severity)).toEqual(["maybe", "deprecated", "safe"]);
  });
});

describe("finding deprecated uses", () => {
  it("finds the lines that use a deprecated member", () => {
    const api = snapshotSource(`
      export interface Res { sendfile(path: string): void }
      declare const res: Res;
      export default res;
    `);
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile("/src/a.ts", `import res from "demo";\nres.sendfile("/x");`);
    expect(findUsages([file], "demo", api).map((u) => [u.path, u.line])).toContainEqual(["Res.sendfile", 2]);
  });
});

describe("markdownReport and deprecations", () => {
  const result = (hits: ScanResult["hits"]) =>
    ({
      from: { name: "express", version: "4.0.0", dir: "", types: undefined },
      to: { name: "express", version: "5.0.0", dir: "", types: undefined },
      changes: hits.map((h) => h.change),
      hits,
      unusedChanges: [],
      changelog: [],
      filesScanned: 3,
    }) as ScanResult;

  it("folds deprecations into their own details block", () => {
    const text = markdownReport(
      result([
        {
          change: { path: "Res.sendfile", kind: "deprecated", severity: "deprecated", message: "is now deprecated", fix: "Use sendFile" },
          usages: [{ path: "Res.sendfile", file: "/repo/src/a.ts", line: 2, column: 1, code: "res.sendfile()" }],
        },
      ]),
      "/repo",
    );
    expect(text).toContain("🕓 Deprecated, will likely break later (1)");
    expect(text).toContain("`src/a.ts:2`");
    expect(text).not.toContain("✅");
  });
});
