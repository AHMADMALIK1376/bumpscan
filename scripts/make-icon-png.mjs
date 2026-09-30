/**
 * Renders extension/icon.svg to extension/icon.png, the 256×256 icon the Marketplace shows.
 * Uses a Chrome or Edge already installed on the machine, so there is nothing to download.
 *
 *   node scripts/make-icon-png.mjs
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter((candidate) => typeof candidate === "string");

const browser = CANDIDATES.find((candidate) => existsSync(candidate));
if (!browser) {
  console.error("No Chrome or Edge found. Set CHROME_PATH to one and run this again.");
  process.exit(1);
}

const svgPath = path.join(process.cwd(), "extension", "icon.svg");
const pngPath = path.join(process.cwd(), "extension", "icon.png");
const svg = await readFile(svgPath, "utf8");

// A transparent page, so the corners around the rounded tile stay see-through.
const page = `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;background:transparent}svg{display:block;width:256px;height:256px}</style>
${svg}`;

const dir = await mkdtemp(path.join(os.tmpdir(), "bumpscan-icon-"));
const htmlPath = path.join(dir, "icon.html");
await writeFile(htmlPath, page);

await run(browser, [
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  "--default-background-color=00000000",
  "--force-device-scale-factor=1",
  "--window-size=256,256",
  `--screenshot=${pngPath}`,
  `file:///${htmlPath.replaceAll("\\", "/")}`,
]);

console.log(`wrote ${pngPath} using ${path.basename(browser)}`);
