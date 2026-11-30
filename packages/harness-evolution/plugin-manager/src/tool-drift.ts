import ts from "typescript";
import { normalizeToolDefinition, type NormalizedToolDefinition, type ToolDefinition } from "@actspace/tool-runtime";
import type { SourceFile } from "./build.js";

// ── Tool definition drift, judged before the user approves ──────────────────────────────────────────────────────
//
// A running tool registry accepts one definition digest per `name@definitionVersion` for its whole life (ABI §3.4). An
// edit that changes a tool's description, schema, effects, modes or concurrency without raising `definitionVersion`
// therefore cannot be replaced in place; it needs a new Harness generation, which is "next message", not "next step".
//
// The new definition is read from the plugin source without running it: the edit is not approved yet, and running
// Agent-written code before approval would defeat the approval. Only `defineTool({...})` / `registerTool(ctx, {...})`
// calls whose definition fields are literals (or top-level `const`s holding literals) can be read this way; any other
// tool (computed definitions, spreads, imported values) is skipped, and the swap fallback after approval covers it.

export type DriftedTool = { readonly name: string; readonly definitionVersion: number };

const UNKNOWN = Symbol("unknown");
type Value = unknown | typeof UNKNOWN;

/** Fields of `ToolInput` (plugin-sdk) that make up the registered definition; the others (`execute`, `permission`, `visible`) do not. */
const DEFINITION_FIELDS = ["pluginId", "name", "description", "inputSchema", "effects", "modes", "concurrency", "sensitiveArgumentPaths", "definitionVersion"] as const;
const REQUIRED_FIELDS = ["pluginId", "name", "description", "inputSchema"] as const;

/** The tool definitions `sources` declare through the SDK with literal fields, normalized like the registry does. */
export function readToolDefinitions(sources: readonly SourceFile[]): NormalizedToolDefinition[] {
  const found = new Map<string, NormalizedToolDefinition>();
  for (const source of sources) {
    const file = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.ES2022, true);
    const constants = topLevelConstants(file);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const argument = node.expression.text === "defineTool" ? node.arguments[0] : node.expression.text === "registerTool" ? node.arguments[1] : undefined;
        const literal = argument === undefined ? undefined : unwrap(argument);
        if (literal !== undefined && ts.isObjectLiteralExpression(literal)) {
          const definition = definitionOf(literal, constants);
          if (definition) found.set(`${definition.name}@${definition.definitionVersion}`, definition);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return [...found.values()];
}

/** Tools in `sources` whose definition differs from the one `digests` (`name@definitionVersion` to digest) already holds. */
export function findToolDrift(sources: readonly SourceFile[], digests: ReadonlyMap<string, string>): DriftedTool[] {
  return readToolDefinitions(sources)
    .filter((definition) => {
      const running = digests.get(`${definition.name}@${definition.definitionVersion}`);
      return running !== undefined && running !== definition.definitionDigest;
    })
    .map((definition) => ({ name: definition.name, definitionVersion: definition.definitionVersion }));
}

/** The one line the approval card and the result give for a drift. */
export function toolDriftNote(drifted: readonly DriftedTool[]): string {
  const names = drifted.map((tool) => tool.name).join("、");
  return `工具 ${names} 的定义变了但 definitionVersion 没升，要换一代 Harness，下一条消息生效；想下一步生效就把 definitionVersion 加 1。`;
}

function definitionOf(literal: ts.ObjectLiteralExpression, constants: ReadonlyMap<string, ts.Expression>): NormalizedToolDefinition | undefined {
  const fields = new Map<string, Value>();
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return undefined;
    const key = propertyName(property.name);
    if (key === undefined) return undefined;
    if (!(DEFINITION_FIELDS as readonly string[]).includes(key)) continue;
    fields.set(key, ts.isShorthandPropertyAssignment(property) ? evaluate(property.name, constants, 0) : evaluate(property.initializer, constants, 0));
  }
  for (const key of REQUIRED_FIELDS) if (!fields.has(key) || fields.get(key) === UNKNOWN) return undefined;
  for (const value of fields.values()) if (value === UNKNOWN) return undefined;
  // Defaults as plugin-sdk's `registerTool` applies them; keep the two in step.
  const definition = {
    abiVersion: 2,
    pluginId: fields.get("pluginId"),
    name: fields.get("name"),
    definitionVersion: fields.get("definitionVersion") ?? 1,
    description: fields.get("description"),
    inputSchema: fields.get("inputSchema"),
    effects: fields.get("effects") ?? [],
    modes: fields.get("modes") ?? ["agent"],
    concurrency: fields.get("concurrency") ?? "exclusive",
    sensitiveArgumentPaths: fields.get("sensitiveArgumentPaths") ?? [],
    resultSchemaVersion: 1,
  } as ToolDefinition;
  try { return normalizeToolDefinition(definition); }
  catch { return undefined; }
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

function topLevelConstants(file: ts.SourceFile): Map<string, ts.Expression> {
  const constants = new Map<string, ts.Expression>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) constants.set(declaration.name.text, declaration.initializer);
    }
  }
  return constants;
}

/** `(x)`, `x as T`, `x satisfies T`, `<T>x`: the value is `x`. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isTypeAssertionExpression(current)) current = current.expression;
  return current;
}

/** The literal value of `node`, or `UNKNOWN` when it depends on anything that would need running code. */
function evaluate(node: ts.Expression, constants: ReadonlyMap<string, ts.Expression>, depth: number): Value {
  if (depth > 20) return UNKNOWN;
  const current = unwrap(node);
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) return current.text;
  if (ts.isNumericLiteral(current)) return Number(current.text);
  if (current.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (current.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (current.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(current) && current.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(current.operand)) return -Number(current.operand.text);
  if (ts.isIdentifier(current)) {
    const initializer = constants.get(current.text);
    return initializer === undefined ? UNKNOWN : evaluate(initializer, constants, depth + 1);
  }
  if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluate(current.left, constants, depth + 1);
    const right = evaluate(current.right, constants, depth + 1);
    return typeof left === "string" && typeof right === "string" ? left + right : UNKNOWN;
  }
  if (ts.isTemplateExpression(current)) {
    let text = current.head.text;
    for (const span of current.templateSpans) {
      const value = evaluate(span.expression, constants, depth + 1);
      if (typeof value !== "string" && typeof value !== "number") return UNKNOWN;
      text += String(value) + span.literal.text;
    }
    return text;
  }
  if (ts.isArrayLiteralExpression(current)) {
    const items: unknown[] = [];
    for (const element of current.elements) {
      const value = ts.isOmittedExpression(element) || ts.isSpreadElement(element) ? UNKNOWN : evaluate(element, constants, depth + 1);
      if (value === UNKNOWN) return UNKNOWN;
      items.push(value);
    }
    return items;
  }
  if (ts.isObjectLiteralExpression(current)) {
    const record: Record<string, unknown> = {};
    for (const property of current.properties) {
      if (!ts.isPropertyAssignment(property)) return UNKNOWN;
      const key = propertyName(property.name);
      const value = key === undefined ? UNKNOWN : evaluate(property.initializer, constants, depth + 1);
      if (key === undefined || value === UNKNOWN) return UNKNOWN;
      record[key] = value;
    }
    return record;
  }
  return UNKNOWN;
}
