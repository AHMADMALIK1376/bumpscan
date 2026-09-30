import { fork } from "node:child_process";
import path from "node:path";
import type { ProjectScan, ScanResult } from "./report.js";

/** Thrown when the user pressed Cancel. */
export class Cancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "Cancelled";
  }
}

export interface RunOptions {
  /** The project folder to scan. */
  cwd: string;
  /** Stops the scan and its process, e.g. when the user presses Cancel. */
  signal?: AbortSignal;
  /** The CLI script to run. Defaults to the copy bundled with the extension; tests use a stand-in. */
  cli?: string;
}

/** The CLI, built from this repository and bundled next to the extension. */
function bundledCli(): string {
  return path.join(__dirname, "cli.js");
}

/**
 * A package name and version range, and nothing else. Arguments never pass through a
 * shell, but the target can come from a package.json someone else wrote, so it is still
 * checked: it must not be able to pose as an option either.
 */
const SAFE_TARGET = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@[\w.*^~><=+-]+$/i;

export function isSafeTarget(target: string): boolean {
  return SAFE_TARGET.test(target) && target.length <= 214;
}

/** Colour codes, in case the environment forces them on. */
function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * Runs the CLI in its own process and parses its JSON. It runs on the editor's own Node
 * (`process.execPath` behaves as plain Node with ELECTRON_RUN_AS_NODE), so nothing needs
 * installing, no shell ever sees the arguments, and a long scan cannot freeze the editor.
 */
export function runCli<T>(args: string[], options: RunOptions): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (options.signal?.aborted) return reject(new Cancelled());

    const child = fork(options.cli ?? bundledCli(), ["--json", ...args], {
      cwd: options.cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      signal: options.signal,
      windowsHide: true,
    });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      outcome();
    };

    child.on("error", (error) => finish(() => reject(options.signal?.aborted ? new Cancelled() : error)));
    child.on("close", (code) => {
      finish(() => {
        if (options.signal?.aborted) return reject(new Cancelled());

        const out = Buffer.concat(stdout).toString("utf8");
        const err = plain(Buffer.concat(stderr).toString("utf8")).trim();
        if (code !== 0) return reject(new Error(err || `bumpscan stopped with exit code ${code}`));

        // Anything printed before the JSON (a warning, say) is ignored.
        const start = out.indexOf("{");
        if (start === -1) return reject(new Error(`bumpscan printed no result:\n${(err || out).slice(0, 400)}`));
        try {
          resolve(JSON.parse(out.slice(start)) as T);
        } catch {
          reject(new Error(`bumpscan printed something that is not JSON:\n${out.slice(0, 400)}`));
        }
      });
    });
  });
}

/** One upgrade, e.g. `express@5`. */
export function scanOne(target: string, options: RunOptions): Promise<ScanResult> {
  if (!isSafeTarget(target)) {
    return Promise.reject(new Error(`"${target}" is not a package name and version, e.g. express@5`));
  }
  // `--` ends the options, so the target is only ever read as a package.
  return runCli<ScanResult>(["--", target], options);
}

/** Every dependency against its latest version. */
export function scanAll(options: RunOptions): Promise<ProjectScan> {
  return runCli<ProjectScan>([], options);
}
