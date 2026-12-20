import type TypeScript from "typescript";

/** One import of a module: the specifier, and where its string literal starts and ends in the module's text. */
export type ModuleImport = readonly [name: string, start: number, end: number];

/**
 * What a module imports, in the order the artifact rules check it. It depends only on the module's text, so a
 * table made once (by an earlier admission, or by a build) serves every admission of the same bytes.
 */
export interface ModuleImports {
  readonly imports: readonly ModuleImport[];
  /** The module has a construct no artifact may contain. `imports` then holds only what comes before it. */
  readonly rejected?: "Unsupported module specifier" | "Non-literal dynamic import" | "Unsupported dynamic code";
  /**
   * The parser read the text once, start to end, and found no syntax error. Only then does replacing a specifier's
   * string literal by another string literal leave every other import as it is, and only then is no import listed
   * twice. Two things break this:
   * - After a syntax error the parser guesses where the broken piece ends, and the guess can depend on the text
   *   that follows, specifiers included: `x = /a] ; import "host"` has an import until the specifier becomes a URL,
   *   whose first `/` then closes the regular expression.
   * - TypeScript reads `await` as a name unless a name, a keyword, a number or a string follows on the same line.
   *   In a module it then parses again from the first top-level statement with such a name, now with `await` as
   *   the operator, and puts the statements of both passes together. The passes can read the same text differently
   *   (after `await` and `{}` on lines of their own, `/ 1 /` is a regular expression in the first pass and two
   *   divisions in the second), and the statements that follow can be in the result twice.
   */
  readonly wellFormed?: true;
}

let compiler: Promise<typeof TypeScript> | undefined;

/**
 * Parses a module and lists its imports. TypeScript is 8.7 MB and takes about 0.3 s to load, so it is loaded by
 * the first call: a Host whose modules all come with a table never loads it.
 */
export async function scanModuleImports(source: string): Promise<ModuleImports> {
  const ts = await (compiler ??= import("typescript").then(module => module.default));
  const ast = ts.createSourceFile("module.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const imports: ModuleImport[] = [];
  let rejected: ModuleImports["rejected"];
  const visit = (node: TypeScript.Node): void => {
    if (rejected) return;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (!ts.isStringLiteral(node.moduleSpecifier)) { rejected = "Unsupported module specifier"; return; }
      imports.push([node.moduleSpecifier.text, node.moduleSpecifier.getStart(ast), node.moduleSpecifier.end]);
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (node.arguments.length !== 1 || !arg || !ts.isStringLiteralLike(arg)) { rejected = "Non-literal dynamic import"; return; }
        imports.push([arg.text, arg.getStart(ast), arg.end]);
      }
      if (ts.isIdentifier(node.expression) && ["require", "eval"].includes(node.expression.text)) { rejected = "Unsupported dynamic code"; return; }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  // `parseDiagnostics` is not in TypeScript's public types. Should it go away, no module counts as well-formed.
  // Only the second pass parses a top-level statement in an await context.
  const wellFormed = (ast as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length === 0
    && !ast.statements.some(statement => statement.flags & ts.NodeFlags.AwaitContext);
  return { imports, ...(rejected ? { rejected } : {}), ...(wellFormed ? { wellFormed } : {}) };
}
