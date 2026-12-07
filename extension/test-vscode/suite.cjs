/**
 * Runs inside a real VS Code window, started by run.cjs with a copy of fixture/ open.
 * It drives the extension the way a person would and checks the marks that appear in the code.
 */
const assert = require("node:assert");
const path = require("node:path");
const vscode = require("vscode");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function marks() {
  return vscode.languages
    .getDiagnostics()
    .flatMap(([uri, list]) => list.filter((d) => d.source === "bumpscan").map((d) => ({ uri, d })));
}

/** Waits until marks that pass `check` show up, or gives up. */
async function waitForMarks(check, timeoutMs = 240000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = marks();
    if (found.length && check(found)) return found;
    await wait(500);
  }
  throw new Error(`timed out; marks so far: ${marks().map(({ d }) => d.message.split("\n")[0]).join(" | ")}`);
}

exports.run = async function run() {
  const say = (line) => console.log(`[bumpscan test] ${line}`);
  const server = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "src", "server.ts"));

  const extension = vscode.extensions.getExtension("AhmadMalik1376.bumpscan-vscode");
  assert.ok(extension, "extension not found");
  await extension.activate();
  say(`activated in VS Code ${vscode.version} (Node ${process.versions.node})`);

  const commands = await vscode.commands.getCommands(true);
  for (const id of ["bumpscan.checkOne", "bumpscan.checkAll", "bumpscan.applyRenames", "bumpscan.clear"]) {
    assert.ok(commands.includes(id), `command missing: ${id}`);
  }
  say("commands registered");

  // 0. Before any scan, package.json offers one on its dependencies section.
  const packageJson = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "package.json"));
  // The command only works on a file the editor has open.
  await vscode.workspace.openTextDocument(packageJson);
  const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", packageJson);
  const lensTitles = lenses.map((lens) => lens.command && lens.command.title);
  assert.ok(
    lensTitles.includes("$(search) bumpscan: check for upgrades that break your code"),
    `package.json lenses: ${lensTitles.join(" | ")}`,
  );
  say("package.json offers a check");

  // 1. A removal: the lines that break are marked, on the name itself.
  // Not awaited: the command waits for the result notification to be dismissed.
  void vscode.commands.executeCommand("bumpscan.checkOne", "express@5");
  const express = await waitForMarks((found) => found.some(({ d }) => d.message.includes("Response.sendfile")));
  const document = await vscode.workspace.openTextDocument(server);
  for (const { uri, d } of express) {
    const kind = d.severity === vscode.DiagnosticSeverity.Error ? "error  " : "warning";
    say(`${kind} ${path.basename(uri.fsPath)}:${d.range.start.line + 1}  "${document.getText(d.range)}"  ${d.message.split("\n")[0]}`);
    assert.ok(d.range.end.character > d.range.start.character, "empty range");
  }
  const textOf = (needle) => {
    const hit = express.find(({ d }) => d.message.startsWith(needle));
    assert.ok(hit, `expected ${needle} to be marked`);
    return document.getText(hit.d.range);
  };
  // The file starts with a byte-order mark; these only line up if it is handled.
  assert.strictEqual(textOf("Request.param"), "param");
  assert.strictEqual(textOf("Response.sendfile"), "sendfile");

  await vscode.commands.executeCommand("bumpscan.clear");
  await wait(300);
  assert.strictEqual(marks().length, 0, "clear did not remove the marks");
  say("clear removed every mark");

  // 2. A rename: the lightbulb offers it, and applying it removes the mark.
  void vscode.commands.executeCommand("bumpscan.checkOne", "chalk@5");
  const chalk = await waitForMarks((found) => found.filter(({ d }) => d.message.startsWith("Level:")).length >= 2);
  const renames = chalk.filter(({ d }) => d.message.startsWith("Level:"));
  for (const { d } of renames) assert.strictEqual(document.getText(d.range), "Level");
  say(`${renames.length} uses of Level marked as renamed`);

  const first = renames.sort((a, b) => a.d.range.start.line - b.d.range.start.line)[0].d;
  const actions = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", server, first.range);
  const titles = actions.map((action) => action.title);
  say(`quick fixes offered: ${titles.join(" | ")}`);
  const rename = actions.find((action) => action.title === "Rename Level to ColorSupportLevel");
  assert.ok(rename, "no rename quick fix");
  assert.ok(titles.includes("Fix all 2 renames bumpscan found"), "no fix-all quick fix");

  assert.ok(await vscode.workspace.applyEdit(rename.edit), "quick fix did not apply");
  await wait(300);
  assert.match(document.lineAt(first.range.start.line).text, /\{ ColorSupportLevel \}/);
  const left = marks().filter(({ d }) => d.message.startsWith("Level:"));
  assert.strictEqual(left.length, 1, "the fixed line is still marked");
  assert.strictEqual(document.getText(left[0].d.range), "Level", "the other mark moved off its name");
  say("quick fix renamed the import and its mark went away");

  // 3. Fix every rename at once, as `--fix` does on the command line.
  await vscode.commands.executeCommand("bumpscan.applyRenames");
  await wait(300);
  assert.doesNotMatch(document.getText(), /\bLevel\b/, "a use of Level was left");
  assert.strictEqual(marks().filter(({ d }) => d.message.startsWith("Level:")).length, 0);
  say("fix-all renamed the rest");

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  say("PASSED");
};
