import { defineConfig } from "tsup";

// Both builds write to out/, which `npm run build` empties first. Neither cleans it
// itself, since the two run side by side and would delete each other's files.
export default defineConfig([
  {
    entry: ["src/extension.ts"],
    outDir: "out",
    // VS Code loads extensions as CommonJS and provides `vscode` at runtime.
    format: ["cjs"],
    target: "node20",
    external: ["vscode"],
    sourcemap: true,
  },
  {
    // The CLI from the repository root, with every dependency bundled in: the extension
    // needs nothing from npm at runtime and always runs the CLI from the same commit.
    entry: { cli: "../src/cli.ts" },
    outDir: "out",
    format: ["cjs"],
    target: "node20",
    noExternal: [/.*/],
    esbuildOptions(options) {
      // Only used to run a package's install scripts, which bumpscan never does.
      options.external = [...(options.external ?? []), "node-gyp/bin/node-gyp.js"];
    },
    minify: true,
  },
]);
