import { Node, Project, type ParameterDeclaration, type SourceFile, type TypeNode } from "ts-morph";

/**
 * A flat list of everything a package makes public, keyed by path:
 * `AxiosRequestConfig` for an export, `AxiosRequestConfig.timeout` for one of its members.
 */
export type ApiSnapshot = Map<string, ApiEntry>;

export type EntryKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "variable"
  | "enum"
  | "namespace"
  | "property"
  | "method"
  | "constructor"
  | "enum-member";

export interface Param {
  name: string;
  type: string;
  optional: boolean;
  rest: boolean;
}

export interface Signature {
  params: Param[];
  returns: string;
  /** Set when this overload is marked `@deprecated`: the tag's text, or "" when it has none. */
  deprecated?: string;
}

export interface ApiEntry {
  path: string;
  name: string;
  /** Path of the export this is a member of. */
  parent?: string;
  kind: EntryKind;
  /** The type as written in the `.d.ts` file. */
  type?: string;
  optional?: boolean;
  signatures?: Signature[];
  /**
   * Set when the entry is marked `@deprecated`: the tag's text, or "" when it has none.
   * Functions and methods record it per overload instead, in their signatures.
   */
  deprecated?: string;
}

/** Type text as written, with spacing and separators normalised so formatting changes don't count. */
function typeText(node: TypeNode | Node | undefined): string {
  if (!node) return "any";
  return node
    .getText()
    // `import("./types.js").Got` and `import("./types").Got` are the same type to a user.
    .replace(/import\("[^"]*"\)\./g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*[;,]\s*}/g, " }")
    .replace(/;\s*/g, ", ")
    .trim();
}

/** TypeScript's own built-in type files, e.g. `lib.es2022.d.ts`. */
function isDefaultLib(file: { getBaseName(): string }): boolean {
  return /^lib\..*\.d\.ts$/.test(file.getBaseName());
}

/**
 * The `@deprecated` tag on a declaration: its text, "" when it has none, or undefined
 * when there is no tag. A variable's comment sits on its `const`/`let` statement.
 */
export function deprecationOf(node: Node): string | undefined {
  const host = Node.isVariableDeclaration(node) ? (node.getVariableStatement() ?? node) : node;
  if (!Node.isJSDocable(host)) return undefined;
  for (const doc of host.getJsDocs()) {
    for (const tag of doc.getTags()) {
      if (tag.getTagName() === "deprecated") return (tag.getCommentText() ?? "").replace(/\s+/g, " ").trim();
    }
  }
  return undefined;
}

/** `{ deprecated }` when the node is deprecated, `{}` otherwise, so entries stay free of empty keys. */
function deprecatedField(node: Node): { deprecated?: string } {
  const text = deprecationOf(node);
  return text === undefined ? {} : { deprecated: text };
}

type SignatureLike = Node & {
  getParameters(): ParameterDeclaration[];
  getReturnTypeNode(): TypeNode | undefined;
};

function signature(node: SignatureLike): Signature {
  return {
    params: node
      .getParameters()
      // `this: X` only says what `this` is inside; callers never pass it.
      .filter((p) => p.getName() !== "this")
      .map((p) => ({
      name: p.getName(),
      type: typeText(p.getTypeNode()),
      optional: p.isOptional(),
      rest: p.isRestParameter(),
    })),
    returns: typeText(node.getReturnTypeNode()),
    ...deprecatedField(node),
  };
}

class Collector {
  readonly entries: ApiSnapshot = new Map();
  private readonly seen = new Set<Node>();

  /** Declaration merging (overloads, `function x` + `namespace x`) lands on one path. */
  private add(entry: ApiEntry) {
    const existing = this.entries.get(entry.path);
    if (!existing) {
      this.entries.set(entry.path, entry);
      return;
    }
    if (entry.signatures) existing.signatures = [...(existing.signatures ?? []), ...entry.signatures];
  }

  declaration(decl: Node, name: string, parent?: string) {
    if (this.seen.has(decl)) return;
    this.seen.add(decl);
    const path = parent ? `${parent}.${name}` : name;
    const base = { path, name, parent, ...deprecatedField(decl) };

    if (Node.isFunctionDeclaration(decl)) {
      // Overloads carry their own `@deprecated`, in their signatures.
      this.add({ path, name, parent, kind: "function", signatures: [signature(decl)] });
    } else if (Node.isClassDeclaration(decl)) {
      this.add({ ...base, kind: "class" });
      this.members(decl.getMembers(), path);
      this.inherited(decl, path);
    } else if (Node.isInterfaceDeclaration(decl)) {
      this.add({ ...base, kind: "interface" });
      this.members(decl.getMembers(), path);
      this.inherited(decl, path);
    } else if (Node.isTypeAliasDeclaration(decl)) {
      const typeNode = decl.getTypeNode();
      if (Node.isTypeLiteral(typeNode)) {
        this.add({ ...base, kind: "type" });
        this.members(typeNode.getMembers(), path);
      } else {
        this.add({ ...base, kind: "type", type: typeText(typeNode) });
      }
    } else if (Node.isEnumDeclaration(decl)) {
      this.add({ ...base, kind: "enum" });
      for (const member of decl.getMembers()) {
        this.add({
          path: `${path}.${member.getName()}`,
          name: member.getName(),
          parent: path,
          kind: "enum-member",
          type: typeText(member.getInitializer()),
          ...deprecatedField(member),
        });
      }
    } else if (Node.isVariableDeclaration(decl)) {
      const typeNode = decl.getTypeNode();
      if (Node.isTypeLiteral(typeNode)) {
        this.add({ ...base, kind: "variable" });
        this.members(typeNode.getMembers(), path);
      } else {
        this.add({ ...base, kind: "variable", type: typeText(typeNode) });
      }
    } else if (Node.isModuleDeclaration(decl) || Node.isSourceFile(decl)) {
      // `namespace x {}` or `export * as x from "./x"`
      this.add({ ...base, kind: "namespace" });
      this.exports(decl.getExportedDeclarations(), path);
    } else if (Node.isExpression(decl)) {
      // `export default someExpression`
      this.add({ ...base, kind: "variable", type: decl.getType().getText(decl) });
    }
  }

  exports(exported: ReadonlyMap<string, Node[]>, parent?: string) {
    for (const [name, decls] of exported) {
      for (const decl of decls) this.declaration(decl, name, parent);
    }
  }

  /**
   * Members that come from `extends`. A member that moved to a base type is still there
   * for users, so it must not look removed. Own members win over inherited ones.
   */
  private inherited(decl: Node, path: string, visited = new Set<Node>([decl])) {
    const bases: Node[] = Node.isInterfaceDeclaration(decl)
      ? decl.getBaseDeclarations()
      : Node.isClassDeclaration(decl)
        ? [decl.getBaseClass()].filter((b): b is NonNullable<typeof b> => !!b)
        : [];

    for (const baseDecl of bases) {
      if (visited.has(baseDecl)) continue;
      visited.add(baseDecl);
      if (!Node.isInterfaceDeclaration(baseDecl) && !Node.isClassDeclaration(baseDecl)) continue;
      // Built-in types (Promise, Array, Error…) live in TypeScript's own `lib.*.d.ts` files.
      // Their members are not the package's API, and reporting them only adds noise.
      // Other packages are kept: `@types/express` holds most of its API in a dependency.
      if (isDefaultLib(baseDecl.getSourceFile())) continue;

      const own = new Collector();
      own.members(baseDecl.getMembers(), path);
      for (const [memberPath, entry] of own.entries) {
        if (!this.entries.has(memberPath)) this.entries.set(memberPath, entry);
      }
      this.inherited(baseDecl, path, visited);
    }
  }

  private members(members: Node[], parent: string) {
    for (const member of members) {
      // Private members (`private x`, `#x`) aren't part of the public API.
      if (Node.isModifierable(member) && member.hasModifier("private")) continue;
      if (Node.hasName(member) && member.getName().startsWith("#")) continue;

      const at = (name: string) => ({ path: `${parent}.${name}`, name, parent, ...deprecatedField(member) });
      // Methods and constructors carry `@deprecated` per overload, in their signatures.
      const callable = (name: string) => ({ path: `${parent}.${name}`, name, parent });

      if (Node.isPropertySignature(member) || Node.isPropertyDeclaration(member)) {
        this.add({
          ...at(member.getName()),
          kind: "property",
          type: typeText(member.getTypeNode()),
          optional: member.hasQuestionToken(),
        });
      } else if (Node.isGetAccessorDeclaration(member)) {
        this.add({ ...at(member.getName()), kind: "property", type: typeText(member.getReturnTypeNode()) });
      } else if (Node.isMethodSignature(member) || Node.isMethodDeclaration(member)) {
        this.add({
          ...callable(member.getName()),
          kind: "method",
          optional: member.hasQuestionToken(),
          signatures: [signature(member)],
        });
      } else if (Node.isConstructorDeclaration(member) || Node.isConstructSignatureDeclaration(member)) {
        this.add({ ...callable("constructor"), kind: "constructor", signatures: [signature(member)] });
      } else if (Node.isCallSignatureDeclaration(member)) {
        this.add({ ...callable("(call)"), kind: "method", signatures: [signature(member)] });
      }
    }
  }
}

function newProject(inMemory = false) {
  return new Project({
    useInMemoryFileSystem: inMemory,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { skipLibCheck: true, noEmit: true },
  });
}

/** Reads a package's entry `.d.ts` file (and every file it imports) into a snapshot. */
export function snapshotApi(typesFile: string): ApiSnapshot {
  const project = newProject();
  const source = project.addSourceFileAtPath(typesFile);
  project.resolveSourceFileDependencies();

  const collector = new Collector();
  collector.exports(source.getExportedDeclarations());
  collectExportEquals(collector, source);
  return collector.entries;
}

/**
 * Older packages export one callable value with `export = e`. That value is what
 * `import express from "express"` gives you, so it is recorded as `(module)`.
 */
function collectExportEquals(collector: Collector, source: SourceFile) {
  for (const assignment of source.getExportAssignments()) {
    if (!assignment.isExportEquals()) continue;
    const expression = assignment.getExpression();
    if (!Node.isIdentifier(expression)) continue;
    for (const declaration of expression.getSymbol()?.getDeclarations() ?? []) {
      collector.declaration(declaration, "(module)");
    }
  }
}

/** Same as {@link snapshotApi}, from source text. Handy for tests. */
export function snapshotSource(code: string): ApiSnapshot {
  const source = newProject(true).createSourceFile("/index.d.ts", code);
  const collector = new Collector();
  collector.exports(source.getExportedDeclarations());
  collectExportEquals(collector, source);
  return collector.entries;
}
