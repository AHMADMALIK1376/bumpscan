import { describe, expect, it } from "vitest";
import { closestProject, dependencyLenses, dependencyPositions, lensTitle, readPositions } from "../src/lenses.js";
import type { DependencyResult, ProjectScan } from "../src/report.js";

const PACKAGE_JSON = `{
  "name": "demo",
  "scripts": { "dependencies": "not a section, just a script name" },
  "dependencies": {
    "axios": "^1.7.9",
    "chalk": "^5.6.2",
    "left-pad": "1.3.0",
    "@scope/odd\\"name": "1.0.0"
  },
  "devDependencies": {
    "vitest": "^5.0.1",
    "local": "workspace:*"
  },
  "overrides": { "axios": "1.7.9" }
}
`;

const result = (partial: Partial<DependencyResult> & { name: string }): DependencyResult => ({
  breaking: 0,
  risky: 0,
  ...partial,
});

const SCAN: ProjectScan = {
  filesScanned: 10,
  results: [
    result({ name: "axios", from: "1.7.9", to: "2.0.0", breaking: 3, risky: 1 }),
    result({ name: "chalk", from: "5.6.2", to: "6.0.0" }),
    result({ name: "left-pad", from: "1.3.0", to: "1.3.0" }),
    result({ name: "vitest", error: "registry unreachable" }),
  ],
};

describe("dependencyPositions", () => {
  it("finds each dependency where it is written, in every dependency section only", () => {
    expect(dependencyPositions(PACKAGE_JSON)).toEqual([
      { name: "axios", section: "dependencies", line: 4, character: 4 },
      { name: "chalk", section: "dependencies", line: 5, character: 4 },
      { name: "left-pad", section: "dependencies", line: 6, character: 4 },
      { name: '@scope/odd"name', section: "dependencies", line: 7, character: 4 },
      { name: "vitest", section: "devDependencies", line: 10, character: 4 },
      { name: "local", section: "devDependencies", line: 11, character: 4 },
    ]);
  });

  it("finds the sections themselves", () => {
    expect(readPositions(PACKAGE_JSON).sections).toEqual([
      { name: "dependencies", line: 3, character: 2 },
      { name: "devDependencies", line: 9, character: 2 },
    ]);
  });

  it("handles CRLF line endings and a one-line file", () => {
    const crlf = PACKAGE_JSON.replace(/\n/g, "\r\n");
    expect(dependencyPositions(crlf)[0]).toEqual({ name: "axios", section: "dependencies", line: 4, character: 4 });
    expect(dependencyPositions(`{"dependencies":{"a":"1","b":"2"}}`).map((d) => [d.name, d.character])).toEqual([
      ["a", 17],
      ["b", 25],
    ]);
  });

  it("keeps working on a half-written file", () => {
    expect(dependencyPositions(`{\n  "dependencies": {\n    "axios": "^1",\n    "ch`).map((d) => d.name)).toEqual(["axios"]);
  });
});

describe("lensTitle", () => {
  it("says what breaks", () => {
    expect(lensTitle(SCAN.results[0]!)).toEqual({
      title: "2.0.0 available · $(error) 3 breaking · $(warning) 1 risky",
      tooltip: "axios 1.7.9 → 2.0.0: 3 changes you use will break. Click to see the lines.",
    });
  });

  it("says when an upgrade is safe, and mentions deprecations", () => {
    expect(lensTitle(SCAN.results[1]!)?.title).toBe("6.0.0 available · $(check) safe for your code");
    expect(lensTitle(result({ name: "x", from: "1.0.0", to: "2.0.0", deprecated: 2 }))?.title).toBe(
      "2.0.0 available · $(history) 2 deprecated · $(check) safe for your code",
    );
  });

  it("shows nothing for an up-to-date dependency, and the error for one that could not be checked", () => {
    expect(lensTitle(SCAN.results[2]!)).toBeUndefined();
    expect(lensTitle(SCAN.results[3]!)).toEqual({
      title: "$(question) bumpscan: could not check",
      tooltip: "registry unreachable",
    });
  });
});

describe("dependencyLenses", () => {
  const options = { cwd: "/repo" };

  it("offers a check before the first scan, on the section line", () => {
    expect(dependencyLenses(PACKAGE_JSON, undefined, options)).toEqual([
      expect.objectContaining({
        line: 3,
        title: "$(search) bumpscan: check for upgrades that break your code",
        command: { id: "bumpscan.checkAll", args: ["/repo"] },
      }),
    ]);
  });

  it("says it is checking while a scan runs, and keeps the old results meanwhile", () => {
    const lenses = dependencyLenses(PACKAGE_JSON, { status: "running", previous: SCAN }, options);
    expect(lenses[0]).toMatchObject({ title: "$(sync~spin) bumpscan: checking your dependencies…" });
    expect(lenses[0]!.command).toBeUndefined();
    expect(lenses).toHaveLength(4);
  });

  it("puts one lens above each dependency with an upgrade, which checks it in the scanned project", () => {
    const lenses = dependencyLenses(PACKAGE_JSON, { status: "done", scan: SCAN }, options);
    expect(lenses.map((l) => [l.line, l.title])).toEqual([
      [3, "$(error) bumpscan: 1 upgrade would break your code, 1 safe"],
      [4, "2.0.0 available · $(error) 3 breaking · $(warning) 1 risky"],
      [5, "6.0.0 available · $(check) safe for your code"],
      [10, "$(question) bumpscan: could not check"],
    ]);
    expect(lenses[1]!.command).toEqual({ id: "bumpscan.checkOne", args: ["axios@2.0.0", "/repo"] });
    expect(lenses[3]!.command).toBeUndefined();
  });

  it("offers a retry when the scan failed", () => {
    const [header] = dependencyLenses(PACKAGE_JSON, { status: "failed", error: "offline" }, options);
    expect(header).toMatchObject({ title: "$(warning) bumpscan: check failed, click to retry", tooltip: "offline" });
  });

  it("has nothing to say about a package.json without dependencies", () => {
    expect(dependencyLenses(`{ "name": "x" }`, undefined, options)).toEqual([]);
  });
});

describe("closestProject", () => {
  it("picks the folder itself or the closest scanned folder above it", () => {
    const scanned = ["/repo", "/repo/packages/app", "/other"];
    expect(closestProject("/repo/packages/app", scanned)).toBe("/repo/packages/app");
    expect(closestProject("/repo/packages/lib", scanned)).toBe("/repo");
    expect(closestProject("/repository", scanned)).toBeUndefined();
  });

  it("matches Windows paths whatever the case or slashes", () => {
    expect(closestProject("d:\\bumpscan\\packages\\a", ["D:\\bumpscan"])).toBe("D:\\bumpscan");
  });
});
