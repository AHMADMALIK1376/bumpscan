# Changelog

## 0.1.1

- A new icon that says what the extension does: a package bumped up a version, and the
  red squiggle it leaves in your code.

## 0.1.0

First release.

- **Check one dependency upgrade…**: pick a package and version, and the lines that
  break are underlined in your code, with the suggested fix in the tooltip.
- **Check every dependency**: every available upgrade, worst first, and drill into any.
  Dependencies that could not be checked (a private package, say) are listed as such,
  never counted as up to date.
- **Quick fix for renames**: a lightbulb renames a renamed export, one use or all of
  them, as a single undoable edit. **Fix every rename it found** does the same from the
  Command Palette.
- Breaking changes show as errors, risky ones as warnings, in the Problems panel. Marks
  follow your edits, and a mark on a line you change goes away.
- Whole-project changes (ESM-only, a newer Node version) are shown as a notification.
- Right-click a `package.json` to check that package, which is handy in a monorepo. With
  several folders open, the one holding the current file is checked.
- The bumpscan CLI (0.2.0) is built in and runs on VS Code's own Node.js in a separate
  process: nothing to install, no shell involved, and scans can be cancelled.
