# Releasing

bumpscan ships three things from this repository. Release them in this order: the
Action runs the CLI from npm, so that version has to exist first.

## 1. The CLI, on npm

```bash
npm version <x.y.z> --no-git-tag-version   # also update the pin in action.yml; a test checks they match
npm test
npm publish                                 # runs typecheck, tests and build first
```

## 2. The GitHub Action

The Action is this repository at a tag. After the npm release:

```bash
git tag v<x.y.z>
git push origin v<x.y.z>
```

Then create a GitHub release from the tag, and tick "Publish this Action to the GitHub
Marketplace" to update the Marketplace listing.

## 3. The VS Code extension

The extension bundles the CLI from this commit, so it does not depend on step 1.

```bash
cd extension
npm version <x.y.z> --no-git-tag-version   # and add the entry to CHANGELOG.md
npm run test:vscode                         # drives it in the oldest VS Code it supports
npm run package                             # makes bumpscan-vscode-<x.y.z>.vsix
```

Upload the `.vsix` at https://marketplace.visualstudio.com/manage/publishers/AhmadMalik1376
(**…** next to the extension → **Update**; for the very first release, **New extension →
Visual Studio Code**). No token is needed that way.

To publish from the command line instead, create a personal access token with the
**Marketplace → Manage** scope in Azure DevOps, then `npx vsce login AhmadMalik1376` and
`npx vsce publish`.

Optionally publish the same `.vsix` to [Open VSX](https://open-vsx.org), which Cursor,
VSCodium and Windsurf install from: `npx ovsx publish bumpscan-vscode-<x.y.z>.vsix -p <token>`.
