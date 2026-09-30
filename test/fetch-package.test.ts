import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractOnce, typesPackageName } from "../src/core/fetch-package.js";

describe("typesPackageName", () => {
  it("maps a plain package", () => {
    expect(typesPackageName("express")).toBe("@types/express");
  });

  it("flattens a scoped package the way DefinitelyTyped does", () => {
    expect(typesPackageName("@tanstack/react-query")).toBe("@types/tanstack__react-query");
  });
});

describe("extractOnce", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "bumpscan-extract-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Stands in for pacote: writes package.json first, like a real npm tarball. */
  const fakeExtract = (failAfterPackageJson = false) => async (_spec: string, dest: string) => {
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, "package.json"), "{}");
    if (failAfterPackageJson) throw new Error("connection reset");
    await writeFile(path.join(dest, "index.d.ts"), "export {};");
  };

  it("unpacks into place", async () => {
    const dir = path.join(root, "pkg", "1.0.0");
    await extractOnce("pkg@1.0.0", dir, fakeExtract());
    expect(existsSync(path.join(dir, "index.d.ts"))).toBe(true);
    // No temporary folder is left next to it.
    expect(await readdir(path.join(root, "pkg"))).toEqual(["1.0.0"]);
  });

  it("leaves nothing that looks complete when the download fails halfway", async () => {
    const dir = path.join(root, "pkg", "1.0.0");
    await expect(extractOnce("pkg@1.0.0", dir, fakeExtract(true))).rejects.toThrow("connection reset");
    expect(existsSync(path.join(dir, "package.json"))).toBe(false);
    // So the next run downloads it again instead of trusting a broken copy.
    await extractOnce("pkg@1.0.0", dir, fakeExtract());
    expect(existsSync(path.join(dir, "index.d.ts"))).toBe(true);
  });

  it("does not download a package it already has", async () => {
    const dir = path.join(root, "pkg", "1.0.0");
    await extractOnce("pkg@1.0.0", dir, fakeExtract());
    let calls = 0;
    await extractOnce("pkg@1.0.0", dir, async () => void calls++);
    expect(calls).toBe(0);
  });

  it("replaces an unfinished folder left by an older version", async () => {
    const dir = path.join(root, "pkg", "1.0.0");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "half.js"), "");
    await extractOnce("pkg@1.0.0", dir, fakeExtract());
    expect(await readdir(dir)).toEqual(["index.d.ts", "package.json"]);
  });

  it("copes with two runs fetching the same version at once", async () => {
    const dir = path.join(root, "pkg", "1.0.0");
    await Promise.all([extractOnce("pkg@1.0.0", dir, fakeExtract()), extractOnce("pkg@1.0.0", dir, fakeExtract())]);
    expect(await readFile(path.join(dir, "index.d.ts"), "utf8")).toBe("export {};");
    expect(await readdir(path.join(root, "pkg"))).toEqual(["1.0.0"]);
  });
});
