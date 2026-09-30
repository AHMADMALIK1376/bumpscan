import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pacote from "pacote";

export interface FetchedPackage {
  name: string;
  version: string;
  /** Folder holding the unpacked package. */
  dir: string;
}

// Versions before 0.2 unpacked in place, so an interrupted download could look complete.
// A fresh folder means none of those copies is ever read again.
const CACHE_ROOT = path.join(os.tmpdir(), "bumpscan-cache");

/** Resolves a version or range to an exact version from the npm registry. */
export async function resolveVersion(name: string, range: string): Promise<string> {
  const manifest = await pacote.manifest(`${name}@${range}`);
  return manifest.version;
}

/** `express` → `@types/express`, `@tanstack/query` → `@types/tanstack__query`. */
export function typesPackageName(name: string): string {
  return name.startsWith("@") ? `@types/${name.slice(1).replace("/", "__")}` : `@types/${name}`;
}

/**
 * Many packages keep their types in a separate `@types/…` package. Those follow the
 * package's major version, so `express@4` pairs with `@types/express@4`.
 */
export async function fetchTypesPackage(name: string, version: string): Promise<FetchedPackage | undefined> {
  const typesName = typesPackageName(name);
  const major = version.split(".")[0] ?? "";

  for (const range of [`^${major}`, "latest"]) {
    try {
      const typesVersion = await resolveVersion(typesName, range);
      return await fetchPackage(typesName, typesVersion);
    } catch {
      // No @types package, or none for that major: try the next option.
    }
  }
  return undefined;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Windows refuses a rename while a virus scanner still holds a file, so try a few times.
 * It stops early when another run already put a complete copy there.
 */
async function moveIntoPlace(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (existsSync(path.join(to, "package.json"))) return;
      if (attempt >= 6 || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw error;
      await wait(attempt * 100);
    }
  }
}

/**
 * Unpacks `spec` into `dir`, once. It lands in a temporary folder first and is renamed into
 * place, so a download that was cancelled or crashed never leaves a half-unpacked package
 * that looks complete, and two runs fetching the same version cannot mix their files.
 */
export async function extractOnce(
  spec: string,
  dir: string,
  extract: (spec: string, dest: string) => Promise<unknown> = (spec, dest) => pacote.extract(spec, dest),
): Promise<void> {
  if (existsSync(path.join(dir, "package.json"))) return;

  const temp = `${dir}.${process.pid}-${randomBytes(4).toString("hex")}.partial`;
  try {
    await extract(spec, temp);
    // Another run may have finished the same package meanwhile; its copy is just as good.
    if (existsSync(path.join(dir, "package.json"))) return;
    // A folder without package.json is not a finished copy (the system may have half
    // cleaned the temp folder), so it is replaced rather than trusted.
    await rm(dir, { recursive: true, force: true });
    await mkdir(path.dirname(dir), { recursive: true });
    await moveIntoPlace(temp, dir);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** Downloads and unpacks one exact version. Each version is fetched once, then reused. */
export async function fetchPackage(name: string, version: string): Promise<FetchedPackage> {
  const dir = path.join(CACHE_ROOT, name.replace("/", "__"), version);
  await extractOnce(`${name}@${version}`, dir);
  return { name, version, dir };
}

/** Never download more than this many dependencies for one package. */
const MAX_DEPENDENCIES = 30;

/**
 * Types often import from other packages (`@types/express` splits across several).
 * Unpacking the dependencies into `node_modules` lets those imports resolve, so the
 * snapshot sees the whole API instead of a stub.
 */
export async function fetchDependencies(pkg: FetchedPackage, depth = 2): Promise<void> {
  const fetched = new Set<string>();

  const walk = async (dir: string, left: number): Promise<void> => {
    if (left <= 0 || fetched.size >= MAX_DEPENDENCIES) return;

    let dependencies: Record<string, string> = {};
    try {
      const json = JSON.parse((await readFile(path.join(dir, "package.json"), "utf8")).replace(/^﻿/, ""));
      dependencies = json.dependencies ?? {};
    } catch {
      return;
    }

    for (const [name, range] of Object.entries(dependencies)) {
      if (fetched.size >= MAX_DEPENDENCIES || fetched.has(name)) continue;
      fetched.add(name);

      const target = path.join(pkg.dir, "node_modules", ...name.split("/"));
      try {
        await extractOnce(`${name}@${range}`, target);
        await walk(target, left - 1);
      } catch {
        // A dependency that won't install is not fatal: its types are simply missing.
      }
    }
  };

  await walk(pkg.dir, depth);
}
