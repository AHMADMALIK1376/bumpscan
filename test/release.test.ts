import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };

const action = readFileSync(new URL("../action.yml", import.meta.url), "utf8");
const extension = JSON.parse(readFileSync(new URL("../extension/package.json", import.meta.url), "utf8"));

describe("the GitHub Action", () => {
  it("runs the CLI version it was released with", () => {
    const pinned = [...action.matchAll(/bumpscan@([\w.-]+)/g)].map((match) => match[1]);
    expect(pinned).toEqual([packageJson.version]);
  });

  it("never pastes pull request text into a shell script", () => {
    // Text someone else wrote may only reach a script through an `env:` entry.
    for (const line of action.split("\n").filter((l) => /\$\{\{\s*(github\.event|inputs\.package)/.test(l))) {
      expect(line, line).toMatch(/^\s+[A-Z_]+: \$\{\{[^}]+\}\}\s*$/);
    }
  });
});

describe("the VS Code extension", () => {
  it("asks for a VS Code whose Node can run the bundled CLI", () => {
    // pacote needs Node 20.17; VS Code 1.95 is the first to ship Node 20.18.
    expect(extension.engines.vscode).toBe("^1.95.0");
    expect(extension.devDependencies["@types/vscode"]).toBe("~1.95.0");
  });
});
