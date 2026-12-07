#!/usr/bin/env node
import { appendFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import ora from "ora";
import pc from "picocolors";
// Bundled in at build time, so `--version` always matches the release.
import packageJson from "../package.json" with { type: "json" };
import { applyFixes } from "./core/apply-fixes.js";
import { markdownReport, titleToUpgrade } from "./core/markdown.js";
import {
  compareUpgrade,
  listDependencies,
  prepareUpgrade,
  scanAllDependencies,
  scanProject,
  type ChangelogNote,
  type Hit,
  type ScanResult,
} from "./index.js";

/** Tells the Action there was nothing to check. */
async function writeEmptyGithubOutput() {
  const file = process.env.GITHUB_OUTPUT;
  if (file) await appendFile(file, "breaking=0\nrisky=0\nmarkdown=\n");
}

/** How many hits of each group to show before folding the rest (unless --all). */
const BREAKING_LIMIT = 25;
const MAYBE_LIMIT = 15;
const CHANGELOG_LIMIT = 8;

const program = new Command();

function short(text: string | undefined, max = 70) {
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function printHit(hit: Hit, cwd: string, icon: string, color: (s: string) => string) {
  const { change, usages } = hit;
  const title = change.path === "(package)" ? "your whole project" : change.path;
  console.log(`  ${icon} ${color(title)}  ${pc.dim(change.message)}`);

  if (change.before !== undefined && change.after !== undefined) {
    console.log(pc.dim(`       before: ${short(change.before)}`));
    console.log(pc.dim(`       after:  ${short(change.after)}`));
  }
  if (change.fix) console.log(`       ${pc.green("💡 fix:")} ${short(change.fix, 80)}`);
  for (const usage of usages) {
    const where = `${path.relative(cwd, usage.file).replaceAll("\\", "/")}:${usage.line}:${usage.column}`;
    console.log(`       ${pc.cyan(where)}  ${pc.dim(short(usage.code, 60))}`);
  }
}

/** Breaking entries from the changelog, the ones about your code first. Never counted as breaking. */
function printChangelog(notes: ChangelogNote[], cwd: string, all: boolean | undefined) {
  if (!notes.length) return;
  console.log(pc.bold(pc.blue(`From the changelog (${notes.length})`)));
  const shown = all ? notes : notes.slice(0, CHANGELOG_LIMIT);
  for (const note of shown) {
    console.log(`  📝 ${pc.blue(note.version)}  ${short(note.text, all ? 280 : 110)}`);
    if (note.usages.length) {
      const where = note.usages
        .slice(0, 3)
        .map((u) => `${path.relative(cwd, u.file).replaceAll("\\", "/")}:${u.line}`)
        .join(", ");
      const more = note.usages.length > 3 ? ` +${note.usages.length - 3} more` : "";
      console.log(`       ${pc.dim(`you use ${note.mentions.join(", ")}:`)} ${pc.cyan(where)}${pc.dim(more)}`);
    }
  }
  if (shown.length < notes.length) console.log(pc.dim(`  …and ${notes.length - shown.length} more (use --all)`));
  console.log();
}

interface CliOptions {
  cwd: string;
  all?: boolean;
  json?: boolean;
  ci?: boolean;
  dev?: boolean;
  markdown?: boolean;
  fix?: boolean;
  githubOutput?: boolean;
  prTitle?: string;
  from?: string;
}

/** Writes the values the GitHub Action reads, when running inside one. */
async function writeGithubOutput(result: ScanResult, cwd: string) {
  const file = process.env.GITHUB_OUTPUT;
  const values = {
    breaking: String(result.hits.filter((h) => h.change.severity === "breaking").length),
    risky: String(result.hits.filter((h) => h.change.severity === "maybe").length),
    markdown: markdownReport(result, cwd),
  };

  if (!file) {
    console.log(`breaking=${values.breaking}\nrisky=${values.risky}`);
    return;
  }
  // Multi-line values need a delimiter block.
  const lines = Object.entries(values).map(([key, value]) => {
    const delimiter = `bumpscan_${Math.random().toString(36).slice(2)}`;
    return `${key}<<${delimiter}\n${value}\n${delimiter}`;
  });
  await appendFile(file, `${lines.join("\n")}\n`);
}

/** Rewrites the renames, then says plainly what still needs a human. */
async function runFixes(hits: Hit[], cwd: string) {
  const { edits, skipped } = await applyFixes(hits);

  if (edits.length) {
    console.log(pc.bold(pc.green(`Fixed (${edits.length})`)));
    for (const edit of edits) {
      const file = path.relative(cwd, edit.file).replaceAll("\\", "/");
      console.log(`  ✏️  ${pc.cyan(`${file}:${edit.line}`)}  ${edit.from} → ${pc.green(edit.to)}`);
    }
    console.log(pc.dim("\n  Check the changes with `git diff` before committing.\n"));
  } else {
    console.log(pc.dim("Nothing could be fixed automatically.\n"));
  }

  if (skipped.length) {
    console.log(pc.yellow(`${skipped.length} breaking change${skipped.length === 1 ? "" : "s"} still need you:`));
    for (const hit of skipped.slice(0, 10)) {
      const what = hit.change.path === "(package)" ? "your whole project" : hit.change.path;
      console.log(`  ${pc.yellow("•")} ${what}  ${pc.dim(hit.change.message)}`);
    }
    console.log();
  }
}

/** `bumpscan` with no package: check every dependency against its latest version. */
async function scanEverything(options: CliOptions) {
  const spinner = options.json ? undefined : ora("Reading package.json…").start();
  try {
    const dependencies = await listDependencies(options.cwd);
    const wanted = dependencies.filter((d) => options.dev !== false || !d.dev);
    if (!wanted.length) {
      spinner?.stop();
      console.log(pc.yellow("No dependencies to check.\n"));
      return;
    }

    let done = 0;
    const scan = await scanAllDependencies(options.cwd, {
      includeDev: options.dev !== false,
      onDone: () => {
        if (spinner) spinner.text = `Checking ${wanted.length} dependencies… (${++done}/${wanted.length})`;
      },
    });
    spinner?.stop();

    if (options.json) {
      console.log(JSON.stringify(scan, null, 2));
      return;
    }

    // Worst first, so the most urgent upgrade is at the top. A dependency that could not be
    // checked has no versions, and must not be mistaken for one that is up to date.
    const failed = scan.results.filter((r) => r.error);
    const upgradable = scan.results
      .filter((r) => !r.error && r.from !== r.to)
      .sort((a, b) => b.breaking - a.breaking || b.risky - a.risky);
    const width = Math.max(...scan.results.map((r) => r.name.length));
    const files = `${scan.filesScanned} file${scan.filesScanned === 1 ? "" : "s"}`;
    console.log(pc.bold(`\n🧨 ${scan.results.length} dependencies · ${files} scanned\n`));

    for (const item of upgradable) {
      const name = item.name.padEnd(width);
      const versions = pc.dim(`${item.from} → ${item.to}`.padEnd(24));
      const deprecatedNote = item.deprecated ? pc.magenta(`  🕓 ${item.deprecated} deprecated`) : "";
      if (item.breaking) {
        console.log(`  ${name}  ${versions}  ${pc.red(`❌ ${item.breaking} breaking`)}${item.risky ? pc.yellow(`  ⚠️ ${item.risky} risky`) : ""}${deprecatedNote}`);
      } else if (item.risky) {
        console.log(`  ${name}  ${versions}  ${pc.yellow(`⚠️ ${item.risky} risky`)}${deprecatedNote}`);
      } else {
        console.log(`  ${name}  ${versions}  ${pc.green("✅ safe for your code")}${deprecatedNote}`);
      }
    }
    for (const item of failed) {
      console.log(`  ${item.name.padEnd(width)}  ${pc.yellow("could not check")}  ${pc.dim(short(item.error, 60))}`);
    }

    const upToDate = scan.results.length - upgradable.length - failed.length;
    if (upToDate) console.log(pc.dim(`\n  ${upToDate} already up to date`));

    const breaking = upgradable.filter((r) => r.breaking);
    const unchecked = failed.length ? ` (${failed.length} could not be checked)` : "";
    console.log(
      breaking.length
        ? pc.dim(`\nRun ${pc.bold(`bumpscan ${breaking[0]!.name}@${breaking[0]!.to}`)} to see the lines that break.\n`)
        : pc.green(`\n✅ No breaking changes in the code you actually use${unchecked}.\n`),
    );

    if (options.ci && breaking.length) process.exitCode = 1;
  } catch (error) {
    spinner?.fail();
    console.error(pc.red(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}

program
  .name("bumpscan")
  .description("See which lines of your code an npm package upgrade will break, before you upgrade.")
  .version(packageJson.version)
  .argument("[package]", "package and version to upgrade to, e.g. axios@2. Leave empty to check every dependency")
  .option("-C, --cwd <dir>", "project folder to scan", process.cwd())
  .option("--all", "list every change, including ones your code never touches")
  .option("--json", "print the result as JSON")
  .option("--ci", "exit with code 1 when your code hits a breaking change")
  .option("--no-dev", "skip devDependencies when checking the whole project")
  .option("--markdown", "print the report as markdown, for a pull request comment")
  .option("--github-output", "write breaking/risky/markdown to $GITHUB_OUTPUT")
  .option("--pr-title <title>", "take the package from a pull request title when none is given")
  .option("--from <version>", "compare against this version instead of the one in package.json")
  .option("--fix", "rewrite the renames in your code (edits files in place)")
  .action(async (input: string | undefined, options: CliOptions) => {
    // Bots title their pull requests "bump axios from 1.2.3 to 2.0.0". On such a pull
    // request package.json already holds the new version, so the title also tells us
    // which version is being replaced.
    const fromTitle = options.prTitle ? titleToUpgrade(options.prTitle) : undefined;
    input ||= fromTitle?.target;
    const fromVersion = options.from ?? (fromTitle?.target === input ? fromTitle?.from : undefined);

    if (!input && (options.markdown || options.githubOutput)) {
      console.log("bumpscan: no package given and the pull request title does not name one, skipping.");
      if (options.githubOutput) await writeEmptyGithubOutput();
      return;
    }

    if (!input) {
      await scanEverything(options);
      return;
    }
    const spinner = options.json ? undefined : ora("Downloading both versions…").start();
    try {
      const plan = await prepareUpgrade(input, options.cwd, fromVersion);
      if (spinner) spinner.text = "Comparing their APIs…";
      const report = await compareUpgrade(plan);
      if (spinner) spinner.text = "Scanning your code…";
      const result = scanProject(report, options.cwd);
      spinner?.stop();

      if (options.githubOutput) await writeGithubOutput(result, options.cwd);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (options.markdown) {
        console.log(markdownReport(result, options.cwd));
        if (options.ci && result.hits.some((h) => h.change.severity === "breaking")) process.exitCode = 1;
        return;
      }

      console.log(pc.bold(`\n🧨 ${result.to.name}  ${pc.dim(result.from.version)} → ${pc.cyan(result.to.version)}`));
      if (result.to.typesPackage) {
        console.log(pc.dim(`   types from ${result.from.typesPackage ?? "?"} → ${result.to.typesPackage}`));
      }
      console.log();

      if (result.from.version === result.to.version) {
        console.log(pc.green("✅ You are already on this version. Nothing to check.\n"));
        return;
      }

      const breaking = result.hits.filter((h) => h.change.severity === "breaking");
      const maybe = result.hits.filter((h) => h.change.severity === "maybe");
      const deprecated = result.hits.filter((h) => h.change.severity === "deprecated");

      const group = (title: string, list: Hit[], limit: number, icon: string, color: (s: string) => string) => {
        if (!list.length) return;
        console.log(pc.bold(color(`${title} (${list.length})`)));
        const shown = options.all ? list : list.slice(0, limit);
        for (const hit of shown) printHit(hit, options.cwd, icon, color);
        if (shown.length < list.length) console.log(pc.dim(`  …and ${list.length - shown.length} more (use --all)`));
        console.log();
      };
      if (breaking.length > BREAKING_LIMIT) {
        console.log(
          pc.yellow(`This upgrade is closer to a rewrite: ${breaking.length} things you use changed.`),
          pc.dim("Reading the changelog first will be faster than fixing them one by one.\n"),
        );
      }
      group("Breaks your code", breaking, BREAKING_LIMIT, "❌", pc.red);
      group("Might break your code", maybe, MAYBE_LIMIT, "⚠️ ", pc.yellow);
      group("Deprecated, will likely break later", deprecated, MAYBE_LIMIT, "🕓", pc.magenta);
      printChangelog(result.changelog, options.cwd, options.all);

      if (result.typesMissingIn) {
        console.log(pc.yellow(`⚠️  v${result.typesMissingIn} ships no type files, so its API could not be compared.`));
        console.log(pc.dim(`   Its types may live in @types/${result.to.name}. Support for that is coming.\n`));
      }

      const files = `${result.filesScanned} file${result.filesScanned === 1 ? "" : "s"}`;
      const aboutYourCode = result.changelog.filter((note) => note.usages.length).length;
      if (!result.hits.length && aboutYourCode) {
        console.log(
          pc.yellow(`No API change touches your code, but ${aboutYourCode} changelog ${aboutYourCode === 1 ? "entry mentions" : "entries mention"} what you use.`),
          pc.dim(`(${files} scanned)\n`),
        );
      } else if (!result.hits.length) {
        console.log(pc.green(`✅ Nothing in your code is affected. ${pc.dim(`(${files} scanned)`)}\n`));
      } else {
        const hitFiles = new Set(result.hits.flatMap((h) => h.usages.map((u) => u.file)));
        console.log(
          pc.dim(
            `${breaking.length} breaking, ${maybe.length} risky` +
              (deprecated.length ? `, ${deprecated.length} deprecated` : "") +
              ` in ${hitFiles.size} of your files ` +
              `· ${result.unusedChanges.length} other changes don't touch your code ` +
              `· ${files} scanned\n`,
          ),
        );
      }

      if (options.fix) await runFixes(result.hits, options.cwd);
      if (options.ci && breaking.length) process.exitCode = 1;
    } catch (error) {
      spinner?.fail();
      console.error(pc.red(error instanceof Error ? error.message : String(error)));
      process.exitCode = 1;
    }
  });

// Always Node-style arguments. Left to guess, commander sees Electron's version inside
// VS Code (where the extension runs this file) and misreads the script path as an argument.
program.parseAsync(process.argv, { from: "node" });
