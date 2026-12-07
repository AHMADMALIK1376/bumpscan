import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import {
  dependencyItems,
  hoverMarkdown,
  npmUrl,
  projectWideChanges,
  shiftProblems,
  summarise,
  toProblems,
  withoutBom,
  type Problem,
  type ProjectScan,
  type ScanResult,
} from "./report.js";
import { closestProject, dependencyLenses, latestScan, type ScanState } from "./lenses.js";
import { Cancelled, scanAll, scanOne, type RunOptions } from "./run.js";
import { Scheduler } from "./schedule.js";
import { statusView } from "./status.js";

let diagnostics: vscode.DiagnosticCollection;
let output: vscode.OutputChannel;
let statusItem: vscode.StatusBarItem;

/** What is drawn in each file, keyed by URI. The one place marks and quick fixes are read from. */
const drawn = new Map<string, Problem[]>();

/**
 * The latest "every dependency" scan of each project folder, whoever started it.
 * The package.json lenses read it, and change whenever it does.
 */
const scans = new Map<string, ScanState>();
const scansChanged = new vscode.EventEmitter<void>();

function setScanState(cwd: string, state: ScanState | undefined) {
  if (state) scans.set(cwd, state);
  else scans.delete(cwd);
  scansChanged.fire();
}

/**
 * Checks every dependency and records the outcome for the lenses. A cancelled scan puts
 * back what was there before; a failed one keeps the old results visible under the error.
 */
async function trackedScanAll(cwd: string, signal?: AbortSignal): Promise<ProjectScan> {
  const previous = latestScan(scans.get(cwd));
  const mine: ScanState = { status: "running", previous };
  setScanState(cwd, mine);
  // A newer run may have replaced this one by the time it ends; then it has nothing to say.
  const stillMine = () => scans.get(cwd) === mine;
  try {
    const scan = await scanAll({ cwd, signal });
    if (stillMine()) setScanState(cwd, { status: "done", scan });
    return scan;
  } catch (error) {
    if (stillMine()) {
      if (error instanceof Cancelled) setScanState(cwd, previous ? { status: "done", scan: previous } : undefined);
      else setScanState(cwd, { status: "failed", error: errorMessage(error), previous });
    }
    throw error;
  }
}

/**
 * At most one "every dependency" scan per project folder. A new one, started by hand or
 * by a change on disk, cancels the one still running.
 */
const scheduler = new Scheduler<ProjectScan>((cwd, signal) => trackedScanAll(cwd, signal), {
  delayMs: 2000,
  // Background scans never pop up: the lens shows the failure, the details go here.
  onError: (cwd, error) => output.appendLine(`  background check of ${cwd} failed: ${errorMessage(error)}`),
});

type AutoScan = "onSave" | "onOpenAndSave" | "off";

function autoScan(): AutoScan {
  return vscode.workspace.getConfiguration("bumpscan").get<AutoScan>("autoScan", "onSave");
}

/** The files whose change means the dependencies changed. */
const DEPENDENCY_FILES = "**/{package.json,package-lock.json,npm-shrinkwrap.json,yarn.lock,pnpm-lock.yaml}";

/**
 * The project a changed file belongs to: one already scanned above it (a monorepo root),
 * else the workspace folder when it is a project, else the file's own folder.
 */
function projectOfFile(uri: vscode.Uri): string | undefined {
  if (uri.scheme !== "file" || uri.fsPath.split(/[\\/]/).includes("node_modules")) return undefined;
  const folder = path.dirname(uri.fsPath);
  const scanned = closestProject(folder, scans.keys());
  if (scanned) return scanned;
  const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
  if (root && closestProject(folder, [root]) && existsSync(path.join(root, "package.json"))) return root;
  return existsSync(path.join(folder, "package.json")) ? folder : undefined;
}

function rescanLater(uri: vscode.Uri) {
  if (autoScan() === "off") return;
  const cwd = projectOfFile(uri);
  if (!cwd) return;
  if (!scheduler.isBusy(cwd)) output.appendLine(`bumpscan  (${path.basename(uri.fsPath)} changed, checking ${projectAt(cwd).label} again)`);
  scheduler.request(cwd);
}

/** With autoScan set to onOpenAndSave, every workspace folder that is a project gets checked once. */
function scanOnOpen() {
  if (autoScan() !== "onOpenAndSave") return;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const cwd = folder.uri.fsPath;
    if (!existsSync(path.join(cwd, "package.json")) || scans.has(cwd)) continue;
    output.appendLine(`bumpscan  (checking ${folder.name} on open)`);
    scheduler.request(cwd);
  }
}

/** The folder a scan runs in: its package.json is the project being checked. */
interface Project {
  cwd: string;
  label: string;
}

function includeRisky(): boolean {
  return vscode.workspace.getConfiguration("bumpscan").get<boolean>("includeRisky", true);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showFailure(error: unknown) {
  const message = errorMessage(error);
  output.appendLine(`  failed: ${message}`);
  void vscode.window.showErrorMessage(`bumpscan failed: ${message.split("\n")[0]}`, "Details").then((choice) => {
    if (choice === "Details") output.show(true);
  });
}

/**
 * Which project to scan. A package.json picked in the explorer wins (handy in a monorepo),
 * then the folder holding the open file, then the only folder, and otherwise the user picks.
 */
function projectAt(cwd: string): Project {
  return { cwd, label: vscode.workspace.asRelativePath(cwd) || path.basename(cwd) };
}

async function pickProject(resource?: vscode.Uri): Promise<Project | undefined> {
  if (resource?.scheme === "file") {
    return projectAt(path.basename(resource.fsPath) === "package.json" ? path.dirname(resource.fsPath) : resource.fsPath);
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.length) {
    void vscode.window.showErrorMessage("bumpscan: open a folder with a package.json first.");
    return undefined;
  }
  const active = vscode.window.activeTextEditor?.document.uri;
  const folder =
    (active && vscode.workspace.getWorkspaceFolder(active)) ||
    (folders.length === 1
      ? folders[0]
      : await vscode.window.showWorkspaceFolderPick({ placeHolder: "Which project should bumpscan check?" }));
  return folder && { cwd: folder.uri.fsPath, label: folder.name };
}

/** Runs a scan behind a cancellable progress notification. Undefined when cancelled or failed. */
async function withScan<T>(title: string, scan: (options: Pick<RunOptions, "signal">) => Promise<T>) {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    async (_progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      try {
        return await scan({ signal: controller.signal });
      } catch (error) {
        if (error instanceof Cancelled) output.appendLine("  cancelled");
        else showFailure(error);
        return undefined;
      }
    },
  );
}

function toDiagnostic(problem: Problem): vscode.Diagnostic {
  const range = new vscode.Range(problem.line, problem.startColumn, problem.line, problem.endColumn);
  const severity = {
    error: vscode.DiagnosticSeverity.Error,
    warning: vscode.DiagnosticSeverity.Warning,
    info: vscode.DiagnosticSeverity.Information,
    hint: vscode.DiagnosticSeverity.Hint,
  }[problem.severity];
  const diagnostic = new vscode.Diagnostic(range, problem.message, severity);
  diagnostic.source = "bumpscan";
  // Shown next to the message in the Problems panel; it links to the version on npm and
  // lets the panel's filter pick out one package.
  diagnostic.code = {
    value: `${problem.packageName}@${problem.toVersion}`,
    target: vscode.Uri.parse(npmUrl(problem.packageName, problem.toVersion)),
  };
  if (problem.deprecated) diagnostic.tags = [vscode.DiagnosticTag.Deprecated];
  return diagnostic;
}

function redraw(uri: vscode.Uri) {
  diagnostics.set(uri, (drawn.get(uri.toString()) ?? []).map(toDiagnostic));
}

function renameCount(): number {
  return [...drawn.values()].flat().filter((problem) => problem.rename).length;
}

function updateContext() {
  void vscode.commands.executeCommand("setContext", "bumpscan.hasRenames", renameCount() > 0);
}

function clear() {
  drawn.clear();
  diagnostics.clear();
  updateContext();
}

/** Every file a scan points at, as the CLI read it. */
async function readTexts(files: string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  await Promise.all(
    [...new Set(files)].map(async (file) => {
      try {
        texts.set(file, withoutBom(await readFile(file, "utf8")));
      } catch {
        texts.set(file, "");
      }
    }),
  );
  return texts;
}

async function show(scan: ScanResult, project: Project) {
  clear();

  const texts = await readTexts(scan.hits.flatMap((hit) => hit.usages.map((usage) => usage.file)));
  const found = toProblems(scan, (file) => texts.get(file) ?? "", includeRisky());
  for (const problem of found) {
    const key = vscode.Uri.file(problem.file).toString();
    drawn.set(key, [...(drawn.get(key) ?? []), problem]);
  }
  for (const key of drawn.keys()) redraw(vscode.Uri.parse(key));
  updateContext();

  const wide = projectWideChanges(scan);
  for (const change of wide) output.appendLine(`  whole project: ${change.message}`);
  for (const note of scan.changelog ?? []) {
    const used = note.usages.length ? `  (you use ${note.mentions.join(", ")})` : "";
    output.appendLine(`  changelog ${note.version}: ${note.text}${used}`);
  }
  output.appendLine(`  ${summarise(scan)} · ${scan.filesScanned} files scanned in ${project.label}`);

  if (!found.length && !wide.length) {
    void vscode.window.showInformationMessage(`bumpscan: ${summarise(scan)}`);
    return;
  }

  const renames = renameCount();
  const actions = ["Show problems", ...(renames ? [`Fix ${renames} rename${renames === 1 ? "" : "s"}`] : []), "Details"];
  const wideNote = wide.length ? ` Also: ${wide.map((change) => change.message).join("; ")}.` : "";
  const choice = await vscode.window.showWarningMessage(`bumpscan: ${summarise(scan)}.${wideNote}`, ...actions);
  if (choice === "Show problems") await vscode.commands.executeCommand("workbench.actions.view.problems");
  else if (choice === "Details") output.show(true);
  else if (choice?.startsWith("Fix ")) await applyRenames();
}

async function dependencyNames(cwd: string): Promise<string[]> {
  try {
    const json = JSON.parse(withoutBom(await readFile(path.join(cwd, "package.json"), "utf8")));
    return [...Object.keys(json.dependencies ?? {}), ...Object.keys(json.devDependencies ?? {})]
      .filter((name) => !name.startsWith("@types/"))
      .sort();
  } catch {
    return [];
  }
}

/** `target` is `express@5` when called from code or tests; from the explorer it is a package.json. */
async function checkOne(target?: string | vscode.Uri, known?: Project) {
  const project = known ?? (await pickProject(target instanceof vscode.Uri ? target : undefined));
  if (!project) return;

  let chosen = typeof target === "string" ? target : undefined;
  if (!chosen) {
    const names = await dependencyNames(project.cwd);
    const picked = names.length
      ? await vscode.window.showQuickPick(names, { placeHolder: "Which dependency are you thinking of upgrading?" })
      : await vscode.window.showInputBox({ prompt: "Package to check, e.g. express" });
    if (!picked) return;

    const version = await vscode.window.showInputBox({
      prompt: `Upgrade ${picked} to which version? (a version, a range like ^5, or latest)`,
      value: "latest",
    });
    if (!version) return;
    chosen = `${picked.trim()}@${version.trim()}`;
  }

  output.appendLine(`bumpscan ${chosen}  (${project.label})`);
  const upgrade = chosen;
  const scan = await withScan(`bumpscan: checking ${upgrade}…`, (options) =>
    scanOne(upgrade, { ...options, cwd: project.cwd }),
  );
  // Shown after the progress closes, so it does not keep spinning while the result waits to be read.
  if (scan) await show(scan, project);
}

async function checkAll(resource?: vscode.Uri) {
  const project = await pickProject(resource);
  if (!project) return;

  output.appendLine(`bumpscan  (every dependency in ${project.label})`);
  const scan = await withScan("bumpscan: checking every dependency…", (options) =>
    scheduler.start(project.cwd, options.signal),
  );
  if (!scan) return;

  const items = dependencyItems(scan);
  if (!items.length) {
    void vscode.window.showInformationMessage("bumpscan: every dependency is already up to date.");
    return;
  }

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: `${items.length} dependencies to look at, worst first. Pick one to see the lines it breaks`,
  });
  if (picked) await checkOne(`${picked.name}@${picked.to ?? "latest"}`, project);
}

/** Replaces each renamed name, but only where the text is still the old name. */
async function renameEdit(entries: [vscode.Uri, Problem[]][]): Promise<[vscode.WorkspaceEdit, number]> {
  const edit = new vscode.WorkspaceEdit();
  let count = 0;
  for (const [uri, problems] of entries) {
    if (!problems.some((problem) => problem.rename)) continue;
    const document = await vscode.workspace.openTextDocument(uri);
    for (const problem of problems) {
      if (!problem.rename) continue;
      const range = new vscode.Range(problem.line, problem.startColumn, problem.line, problem.endColumn);
      if (document.getText(range) !== problem.rename.from) continue;
      edit.replace(uri, range, problem.rename.to);
      count++;
    }
  }
  return [edit, count];
}

/** Every rename bumpscan found, as one undoable edit. The editor version of `--fix`. */
async function applyRenames() {
  const entries = [...drawn.entries()].map(([key, problems]) => [vscode.Uri.parse(key), problems] as [vscode.Uri, Problem[]]);
  const [edit, count] = await renameEdit(entries);
  if (!count) {
    void vscode.window.showInformationMessage("bumpscan: there is nothing left to rename.");
    return;
  }
  await vscode.workspace.applyEdit(edit);
  void vscode.window.showInformationMessage(
    `bumpscan: renamed ${count} use${count === 1 ? "" : "s"}. Undo with Ctrl+Z; the other changes still need you.`,
  );
}

/** The lightbulb on a renamed name. */
const quickFixes: vscode.CodeActionProvider = {
  provideCodeActions(document, _range, context) {
    const problems = drawn.get(document.uri.toString()) ?? [];
    const actions: vscode.CodeAction[] = [];

    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== "bumpscan") continue;
      const { start, end } = diagnostic.range;
      const problem = problems.find(
        (p) => p.rename && p.line === start.line && p.startColumn === start.character && p.endColumn === end.character,
      );
      if (!problem?.rename || document.getText(diagnostic.range) !== problem.rename.from) continue;

      const action = new vscode.CodeAction(
        `Rename ${problem.rename.from} to ${problem.rename.to}`,
        vscode.CodeActionKind.QuickFix,
      );
      action.edit = new vscode.WorkspaceEdit();
      action.edit.replace(document.uri, diagnostic.range, problem.rename.to);
      action.diagnostics = [diagnostic];
      action.isPreferred = true;
      actions.push(action);
    }

    const total = renameCount();
    if (actions.length && total > 1) {
      const all = new vscode.CodeAction(`Fix all ${total} renames bumpscan found`, vscode.CodeActionKind.QuickFix);
      all.command = { command: "bumpscan.applyRenames", title: all.title };
      actions.push(all);
    }
    return actions;
  },
};

function codeLensEnabled(): boolean {
  return vscode.workspace.getConfiguration("bumpscan").get<boolean>("codeLens.enabled", true);
}

/** The line above each dependency in package.json: what upgrading it does to your code. */
const packageJsonLenses: vscode.CodeLensProvider = {
  onDidChangeCodeLenses: scansChanged.event,
  provideCodeLenses(document) {
    if (!codeLensEnabled() || document.uri.scheme !== "file") return [];
    if (document.uri.fsPath.split(/[\\/]/).includes("node_modules")) return [];

    const folder = path.dirname(document.uri.fsPath);
    const cwd = closestProject(folder, scans.keys()) ?? folder;
    return dependencyLenses(document.getText(), scans.get(cwd), { cwd }).map((lens) => {
      const range = new vscode.Range(lens.line, lens.character, lens.line, lens.character);
      return new vscode.CodeLens(range, {
        title: lens.title,
        tooltip: lens.tooltip,
        // A lens without a command is plain text.
        command: lens.command?.id ?? "",
        arguments: lens.command?.args,
      });
    });
  },
};

function problemsWithKey(key: string): [vscode.Uri, Problem][] {
  return [...drawn.entries()].flatMap(([uri, problems]) =>
    problems.filter((problem) => problem.key === key).map((problem) => [vscode.Uri.parse(uri), problem] as [vscode.Uri, Problem]),
  );
}

/** The details behind a mark, with the old and new type and a way to every other use. */
const hovers: vscode.HoverProvider = {
  provideHover(document, position) {
    const here = (drawn.get(document.uri.toString()) ?? []).filter(
      (p) => p.line === position.line && p.startColumn <= position.character && position.character <= p.endColumn,
    );
    if (!here.length) return undefined;

    const markdown = new vscode.MarkdownString(
      here.map((problem) => hoverMarkdown(problem, problemsWithKey(problem.key).length)).join("\n\n---\n\n"),
      true,
    );
    markdown.isTrusted = { enabledCommands: ["bumpscan.showUses"] };
    const first = here[0]!;
    return new vscode.Hover(markdown, new vscode.Range(first.line, first.startColumn, first.line, first.endColumn));
  },
};

/** Every place that uses one change, to jump between them. */
async function showUses(key: string) {
  const uses = problemsWithKey(key);
  if (!uses.length) return;
  const picked = await vscode.window.showQuickPick(
    uses.map(([uri, problem]) => ({
      label: `${vscode.workspace.asRelativePath(uri)}:${problem.line + 1}`,
      description: problem.code,
      uri,
      problem,
    })),
    { placeHolder: `${uses.length} uses of ${uses[0]![1].details.title} (${uses[0]![1].upgrade})` },
  );
  if (!picked) return;
  const { line, startColumn, endColumn } = picked.problem;
  await vscode.window.showTextDocument(picked.uri, { selection: new vscode.Range(line, startColumn, line, endColumn) });
}

function updateStatus() {
  const view = statusView(scans.values(), {
    showWhenClean: vscode.workspace.getConfiguration("bumpscan").get<boolean>("statusBar.showWhenClean", false),
  });
  if (!view.visible) {
    statusItem.hide();
    return;
  }
  statusItem.text = view.text;
  statusItem.tooltip = view.tooltip;
  statusItem.backgroundColor = view.tone ? new vscode.ThemeColor(`statusBarItem.${view.tone}Background`) : undefined;
  statusItem.show();
}

/** Marks stay on their lines while the file is edited; a mark on an edited line goes away. */
function followEdits(event: vscode.TextDocumentChangeEvent) {
  const key = event.document.uri.toString();
  const problems = drawn.get(key);
  if (!problems?.length || !event.contentChanges.length) return;

  const shifted = shiftProblems(
    problems,
    event.contentChanges.map((change) => ({
      startLine: change.range.start.line,
      endLine: change.range.end.line,
      newLines: change.text.split("\n").length - 1,
    })),
  );
  drawn.set(key, shifted);
  redraw(event.document.uri);
  if (shifted.length !== problems.length) updateContext();
}

export function activate(context: vscode.ExtensionContext) {
  diagnostics = vscode.languages.createDiagnosticCollection("bumpscan");
  output = vscode.window.createOutputChannel("bumpscan");
  statusItem = vscode.window.createStatusBarItem("bumpscan.status", vscode.StatusBarAlignment.Left, 50);
  statusItem.name = "bumpscan";
  statusItem.command = "bumpscan.checkAll";

  const code = [
    { scheme: "file", language: "typescript" },
    { scheme: "file", language: "typescriptreact" },
    { scheme: "file", language: "javascript" },
    { scheme: "file", language: "javascriptreact" },
  ];

  context.subscriptions.push(
    diagnostics,
    output,
    // `checkOne` also takes a target like `express@5`, for other extensions, tasks and tests.
    // A lens passes the project folder too, so a monorepo package is checked from its root.
    // The explorer passes the selected files as the second argument, which is not a string.
    vscode.commands.registerCommand("bumpscan.checkOne", (target?: string | vscode.Uri, cwd?: unknown) =>
      checkOne(target, typeof cwd === "string" ? projectAt(cwd) : undefined),
    ),
    vscode.commands.registerCommand("bumpscan.checkAll", (resource?: vscode.Uri | string) =>
      checkAll(typeof resource === "string" ? vscode.Uri.file(resource) : resource),
    ),
    vscode.commands.registerCommand("bumpscan.applyRenames", () => applyRenames()),
    vscode.commands.registerCommand("bumpscan.clear", () => clear()),
    vscode.commands.registerCommand("bumpscan.showUses", (key: string) => showUses(key)),
    vscode.languages.registerHoverProvider(code, hovers),
    statusItem,
    scansChanged.event(updateStatus),
    vscode.languages.registerCodeActionsProvider(code, quickFixes, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    vscode.workspace.onDidChangeTextDocument(followEdits),
    scansChanged,
    vscode.languages.registerCodeLensProvider({ scheme: "file", pattern: "**/package.json" }, packageJsonLenses),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("bumpscan")) scansChanged.fire();
      if (event.affectsConfiguration("bumpscan.autoScan")) scanOnOpen();
    }),
  );

  const watcher = vscode.workspace.createFileSystemWatcher(DEPENDENCY_FILES);
  context.subscriptions.push(
    watcher,
    watcher.onDidChange(rescanLater),
    watcher.onDidCreate(rescanLater),
    { dispose: () => scheduler.dispose() },
  );
  scanOnOpen();
}

export function deactivate() {
  scheduler.dispose();
  drawn.clear();
}
