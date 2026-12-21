import type TypeScript from "typescript";

/** One import of a module: the specifier, and where its string literal starts and ends in the module's text. */
export type ModuleImport = readonly [name: string, start: number, end: number];

/**
 * What a module imports, in the order the artifact rules check it. It depends only on the module's text, so a
 * table made once (by an earlier admission, or by a build) serves every admission of the same bytes.
 */
export interface ModuleImports {
  readonly imports: readonly ModuleImport[];
  /**
   * The module has something no artifact may contain. `imports` then holds only what comes before it, and nothing
   * for a syntax error: what a parser makes of the text after one is a guess.
   */
  readonly rejected?: "Syntax error" | "Unsupported module specifier" | "Non-literal dynamic import" | "Unsupported dynamic code";
}

let compiler: Promise<typeof TypeScript> | undefined;

/**
 * Node runs every module file of an artifact as a module, where `await` is the operator wherever it stands. At the
 * top level of a file TypeScript takes it for a name unless a name, a keyword, a number or a string follows on the
 * same line, and what it then makes of the text is not always what Node runs: after `await` and `{}` on lines of
 * their own, `/ import("x") / 1` is a regular expression to TypeScript and a division by an import to Node. Inside
 * an async function TypeScript reads `await` as Node does, and its parser takes `import` and `export` declarations
 * there, so the module is parsed as the body of this one.
 */
const OPEN = "async()=>{";
const CLOSE = "\n}";

/**
 * Parses a module and lists its imports. TypeScript is 8.7 MB and takes about 0.3 s to load, so it is loaded by
 * the first call: a Host whose modules all come with a table never loads it.
 */
export async function scanModuleImports(source: string): Promise<ModuleImports> {
  const ts = await (compiler ??= import("typescript").then(module => module.default));
  // `#!` starts a comment only as the first characters of a file. Blanks keep every later place where it was.
  const text = OPEN + source.replace(/^\ufeff?#!.*/, line => " ".repeat(line.length)) + CLOSE;
  const ast = ts.createSourceFile("module.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const [statement] = ast.statements;
  const body = statement && ts.isExpressionStatement(statement) && ts.isArrowFunction(statement.expression) && ts.isBlock(statement.expression.body) ? statement.expression.body : undefined;
  // After a syntax error the parser guesses where the broken piece ends, and Node may see no error there at all: it
  // knows newer letters, for one. `parseDiagnostics` is not in TypeScript's public types; should it go away, every
  // module is rejected. A body that ends early was closed by the module's own `}`, which leaves text outside it.
  if ((ast as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length !== 0 || body?.end !== text.length) return { imports: [], rejected: "Syntax error" };
  const imports: ModuleImport[] = [];
  const list = (specifier: TypeScript.StringLiteralLike): void => { imports.push([specifier.text, specifier.getStart(ast) - OPEN.length, specifier.end - OPEN.length]); };
  let rejected: ModuleImports["rejected"];
  const visit = (node: TypeScript.Node): void => {
    if (rejected) return;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (!ts.isStringLiteral(node.moduleSpecifier)) { rejected = "Unsupported module specifier"; return; }
      list(node.moduleSpecifier);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      // `import.defer()` and `import.source()` load a module as `import()` does. `import.meta` is an object.
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isMetaProperty(callee) && callee.keywordToken === ts.SyntaxKind.ImportKeyword && callee.name.text !== "meta")) {
        const arg = node.arguments[0];
        if (node.arguments.length !== 1 || !arg || !ts.isStringLiteralLike(arg)) { rejected = "Non-literal dynamic import"; return; }
        list(arg);
      }
      if (ts.isIdentifier(callee) && ["require", "eval"].includes(callee.text)) { rejected = "Unsupported dynamic code"; return; }
    }
    ts.forEachChild(node, visit);
  };
  body.statements.forEach(visit);
  return { imports, ...(rejected ? { rejected } : {}) };
}
