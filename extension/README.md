# 🧨 bumpscan for VS Code

**See which lines of your code an npm upgrade will break, without leaving the editor.**

Thinking of upgrading express? Run one command and the lines that break are underlined
in red, with the fix in the tooltip. Renames are fixed for you with one click.

![bumpscan finding two removed express methods, with file names and line numbers](https://raw.githubusercontent.com/AHMADMALIK1376/bumpscan/main/docs/demo.png)

`npm outdated` tells you a new version exists. bumpscan tells you what it does to *your* code:
of the 172 changes between two axios versions, the 6 your project actually touches.

## Commands

Press `Ctrl+Shift+P` (`Cmd+Shift+P` on a Mac) and type "bumpscan", or right-click a
`package.json` in the Explorer:

| Command | What it does |
|---|---|
| **bumpscan: Check one dependency upgrade…** | Pick a package and a version, then see the lines it breaks |
| **bumpscan: Check every dependency** | Lists every upgrade, worst first, and drills into any of them |
| **bumpscan: Fix every rename it found** | Renames every use of a renamed export in one undoable edit |
| **bumpscan: Clear results** | Removes the marks from your code |

Breaking changes appear as **red errors**, risky ones as **yellow warnings**, uses of APIs
that became `@deprecated` as **struck-through hints**, and code that a breaking changelog
entry talks about as **information**, all in the Problems panel. Each one links to the
version on npm, and you can filter the panel by package. Changes that affect the whole
project, such as a package going ESM-only or needing a newer Node, are shown as a
notification, since they belong to no single line.

## Right in package.json

Above each dependency, bumpscan says what upgrading it does to your code:

```jsonc
  // ✖ bumpscan: 1 upgrade would break your code, 1 safe
  "dependencies": {
    // 2.0.0 available · ✖ 3 breaking · ⚠ 1 risky
    "axios": "^1.7.9",
    // 6.0.0 available · ✔ safe for your code
    "chalk": "^5.6.2",
```

Click one to see the lines it breaks. Dependencies that are up to date get nothing, so the
file stays clean. Before the first check, the line above `"dependencies"` offers one.

When `package.json` or a lockfile changes (you edit it, or `npm install` runs), bumpscan
checks again in the background, a couple of seconds after the last change. Background
checks never open popups, and a new one cancels the one still running.

## Hover and status bar

Hover a marked name to see what changed, the old and new type, the fix, and **Show every
use**, which lists every line that uses the same change. The status bar shows the total
(`✖ 3 breaking ⚠ 1 risky`), spins while a check runs, and checks again when clicked.

## Quick fixes for renames

When an export was only renamed (chalk's `Level` became `ColorSupportLevel`), the mark has a
lightbulb: **Rename Level to ColorSupportLevel**, or **Fix all renames bumpscan found**. It only
rewrites text that still reads exactly the old name, and it is a normal edit, so `Ctrl+Z`
undoes it. Everything else, such as a removed method, needs a decision, so it is shown and
left to you.

## What it checks

| Check | Example |
|---|---|
| Removed exports and members | `res.sendfile()` is gone in express 5 |
| Renames | `Level` → `ColorSupportLevel` |
| Options that became required | `config.url` must now be set |
| Wrong number of arguments | `new CanceledError(a, b, c, d)` no longer fits |
| Type changes | `number` → `Milliseconds` |
| ESM-only packages | `require("chalk")` stops working |
| Higher minimum Node version | now needs Node 18+ |

Packages that ship no types of their own are read from `@types/*`, so express, lodash
and friends work too. Monorepos work as well: right-click the `package.json` of the
package you want to check.

## Requirements

None beyond VS Code 1.95 or newer. The bumpscan engine is built into the extension and
runs on VS Code's own Node.js, in a separate process so the editor never freezes. A scan
can be cancelled at any time from its notification.

It needs to reach the npm registry, to download the two versions being compared.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `bumpscan.includeRisky` | `true` | Also mark changes that *might* break your code |
| `bumpscan.codeLens.enabled` | `true` | Show upgrade results above each dependency in `package.json` |
| `bumpscan.autoScan` | `onSave` | Check again when `package.json` or a lockfile changes; `onOpenAndSave` also checks when a project opens; `off` only when you ask |
| `bumpscan.statusBar.showWhenClean` | `false` | Keep the status bar item when nothing breaks |

## Privacy

No AI, no account, no telemetry. Everything runs on your machine; the only network use is
npm, to download the two versions being compared.

## Also available

- **CLI:** `npx bumpscan` checks every dependency from the terminal ([npm](https://www.npmjs.com/package/bumpscan)).
- **GitHub Action:** comments on Dependabot and Renovate pull requests with the lines that break
  ([setup](https://github.com/AHMADMALIK1376/bumpscan#github-action)).

## Develop

The extension bundles the CLI from the repository root, so install both:

```bash
npm install                # in the repository root
cd extension && npm install
npm run build
npm test                   # the pure logic, no editor needed
npm run test:vscode        # drives the extension in a real VS Code window
npm run package            # builds a .vsix
```

## Links

- [Source and issues](https://github.com/AHMADMALIK1376/bumpscan)
- [CLI on npm](https://www.npmjs.com/package/bumpscan)

MIT © Muhammad Ahmad Malik
