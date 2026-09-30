import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Cancelled, isSafeTarget, runCli, scanAll, scanOne } from "../src/run.js";

const here = __dirname;
const cli = path.join(here, "fake-cli.cjs");
const cwd = realpathSync(os.tmpdir());

describe("isSafeTarget", () => {
  it("accepts ordinary packages and ranges", () => {
    for (const target of ["express@5", "axios@1.20.0", "chalk@^5.0.0", "zod@latest", "ts-node@>=10"]) {
      expect(isSafeTarget(target), target).toBe(true);
    }
  });

  it("accepts scoped packages", () => {
    expect(isSafeTarget("@tanstack/react-query@5.1.0")).toBe(true);
    expect(isSafeTarget("@types/node@^22")).toBe(true);
  });

  it("rejects anything that is not a package and a version", () => {
    for (const target of [
      "express@5 && calc",
      "express@5; rm -rf /",
      "express@5 | more",
      "express@$(whoami)",
      "express@5`whoami`",
      'express@5"',
      "../../etc/passwd@1",
      "express@5\nwhoami",
      "--cwd=/etc@1",
      "",
    ]) {
      expect(isSafeTarget(target), target).toBe(false);
    }
  });

  it("rejects a name without a version", () => {
    expect(isSafeTarget("express")).toBe(false);
  });

  it("refuses to run an unsafe target", async () => {
    await expect(scanOne("express@5 && calc", { cwd, cli })).rejects.toThrow(/not a package name/);
  });
});

describe("running the CLI", () => {
  it("asks for JSON and ends the options before the target", async () => {
    const result = (await scanOne("express@>=5", { cwd, cli })) as unknown as { args: string[] };
    // `>=5` reaches the CLI untouched: no shell sits in between to read `>` as a redirect.
    expect(result.args).toEqual(["--json", "--", "express@>=5"]);
  });

  it("runs in the project folder, as plain Node", async () => {
    const result = (await scanAll({ cwd, cli })) as unknown as { args: string[]; cwd: string; electronAsNode: string };
    expect(result.args).toEqual(["--json"]);
    expect(realpathSync(result.cwd)).toBe(cwd);
    expect(result.electronAsNode).toBe("1");
  });

  it("skips anything printed before the JSON", async () => {
    await expect(runCli(["--", "noisy@1"], { cwd, cli })).resolves.toMatchObject({ args: ["--json", "--", "noisy@1"] });
  });

  it("passes on the CLI's own error, without colour codes", async () => {
    await expect(scanOne("fail@1", { cwd, cli })).rejects.toThrow(/^404 Not Found - GET https:\/\/registry\.npmjs\.org\/fail$/);
  });

  it("says so when the CLI prints no result", async () => {
    await expect(scanOne("silent@1", { cwd, cli })).rejects.toThrow(/printed no result/);
  });

  it("stops the process when cancelled", async () => {
    const controller = new AbortController();
    const running = scanOne("slow@1", { cwd, cli, signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    await expect(running).rejects.toBeInstanceOf(Cancelled);
  });

  it("does not start at all when already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(scanOne("express@5", { cwd, cli, signal: controller.signal })).rejects.toBeInstanceOf(Cancelled);
  });
});

// The real bundle, once `npm run build` has made it.
const bundled = path.join(here, "..", "out", "cli.js");
const rootPackage = path.join(here, "..", "..", "package.json");

describe.skipIf(!existsSync(bundled))("the bundled CLI", () => {
  it("runs on its own and is the version in the repository", () => {
    const { version } = JSON.parse(readFileSync(rootPackage, "utf8")) as { version: string };
    expect(execFileSync(process.execPath, [bundled, "--version"], { cwd, encoding: "utf8" }).trim()).toBe(version);
  });

  it("reads its arguments when run by VS Code's Electron", async () => {
    // Commander treats an Electron process as a packaged app unless told otherwise, and then
    // takes the script path for the package: "too many arguments". A package missing from the
    // project gets a clear error before anything is downloaded, so this needs no network.
    const project = path.join(here, "..", "test-vscode", "fixture");
    const failure = await new Promise<string>((resolve) => {
      execFile(
        process.execPath,
        ["-r", path.join(here, "as-electron.cjs"), bundled, "--json", "--", "left-pad@1"],
        { cwd: project, encoding: "utf8" },
        (_error, _stdout, stderr) => resolve(stderr),
      );
    });
    expect(failure).not.toContain("too many arguments");
    expect(failure).toContain('"left-pad" is not in');
  });
});
