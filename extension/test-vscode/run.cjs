/**
 * Drives the extension inside a real VS Code window:
 *
 *   npm run test:vscode                         # the oldest VS Code the extension supports
 *   VSCODE_VERSION=stable npm run test:vscode   # the newest
 *
 * VS Code is downloaded to the system's temp folder the first time, outside the repository.
 * The fixture project is copied to a temporary folder, since the test applies quick fixes to it.
 */
const { cpSync, mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runTests } = require("@vscode/test-electron");
const { engines } = require("../package.json");

async function main() {
  const cache = path.join(os.tmpdir(), "bumpscan-vscode-test");
  const workspace = mkdtempSync(path.join(os.tmpdir(), "bumpscan-vscode-"));
  cpSync(path.join(__dirname, "fixture"), workspace, { recursive: true });
  try {
    await runTests({
      version: process.env.VSCODE_VERSION || engines.vscode.replace(/^\^/, ""),
      cachePath: cache,
      extensionDevelopmentPath: path.join(__dirname, ".."),
      extensionTestsPath: path.join(__dirname, "suite.cjs"),
      launchArgs: [
        workspace,
        // Its own settings and extensions, kept out of the repository and away from yours.
        `--user-data-dir=${path.join(cache, "user-data")}`,
        `--extensions-dir=${path.join(cache, "extensions")}`,
        "--disable-extensions",
        "--disable-workspace-trust",
        "--skip-welcome",
      ],
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
