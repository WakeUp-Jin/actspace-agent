import assert from "node:assert/strict";
import test from "node:test";
import { analyze, applyBaseline } from "../check-plugin-identity.mjs";

const rules = (files, options) => analyze(files, options).map((item) => `${item.rule} ${item.file}:${item.line} ${item.name}`);

test("instanceof: reports a class imported from another @actspace package, not one from the same package or a base package", () => {
  const files = [
    { file: "packages/a/tool/src/run.ts", pkg: "@actspace/tool", text: [
      'import { ToolError } from "@actspace/tool-runtime";',
      'import { HostError } from "@actspace/shared/host-protocol";',
      'import { LocalError } from "./errors.js";',
      "export const a = (e: unknown) => e instanceof ToolError;",
      "export const b = (e: unknown) => e instanceof LocalError || e instanceof HostError || e instanceof Error;",
    ].join("\n") },
    { file: "packages/a/tool/src/same.ts", pkg: "@actspace/tool", text: 'import { Mine } from "@actspace/tool";\nexport const c = (e: unknown) => e instanceof Mine;' },
    { file: "packages/a/tool/src/types.ts", pkg: "@actspace/tool", text: 'import type { ToolError } from "@actspace/tool-runtime";\nexport type X = ToolError;' },
  ];
  assert.deepEqual(rules(files), ["instanceof packages/a/tool/src/run.ts:4 ToolError"]);
});

test("symbol: reports an exported or projection-key Symbol(), not Symbol.for or a local one", () => {
  const files = [{ file: "packages/a/p/src/state.ts", pkg: "@actspace/p", text: [
    'export const EXPORTED = Symbol("exported");',
    'const KEY = Symbol("key");',
    'const SAFE = Symbol.for("actspace.safe");',
    'const LOCAL = Symbol("local");',
    "export function read(journal: any) { return [journal.project(KEY, () => 0, (n: number) => n), journal.project(SAFE, () => 0, (n: number) => n), LOCAL]; }",
  ].join("\n") }];
  assert.deepEqual(rules(files), ["symbol packages/a/p/src/state.ts:1 EXPORTED", "symbol packages/a/p/src/state.ts:2 KEY"]);
});

test("module-state: reports a mutated module collection reached from another package, not a private or read-only one", () => {
  const files = [
    { file: "packages/a/p/src/registry.ts", pkg: "@actspace/p", text: [
      "const seen = new WeakSet<object>();",
      "const cache = new Map<string, number>();",
      'const NAMES = new Set(["a", "b"]);',
      "function remember(value: object) { seen.add(value); }",
      "export function mark(value: object) { remember(value); }",
      "export function cached(key: string) { if (!cache.has(key)) cache.set(key, 1); return cache.get(key); }",
      "export function known(name: string) { return NAMES.has(name); }",
    ].join("\n") },
    { file: "packages/a/q/src/use.ts", pkg: "@actspace/q", text: 'import { mark, known } from "@actspace/p";\nexport const run = () => { mark({}); return known("a"); };' },
  ];
  assert.deepEqual(rules(files), ["module-state packages/a/p/src/registry.ts:1 seen"]);
});

test("session-import: reports value imports from the session packages in Harness files only, allowing service keys", () => {
  const files = [
    { file: "packages/a/h/src/run.ts", pkg: "@actspace/h", text: [
      'import { SessionJournal, SESSION_JOURNAL_SERVICE } from "@actspace/session-journal";',
      'import type { SessionHandle } from "@actspace/session-persistence";',
      "export const x = [SessionJournal, SESSION_JOURNAL_SERVICE];",
    ].join("\n") },
    { file: "packages/a/host/src/run.ts", pkg: "@actspace/host", text: 'import { SessionJournal } from "@actspace/session-journal";\nexport const y = SessionJournal;' },
  ];
  assert.deepEqual(rules(files, { harnessFiles: new Set(["packages/a/h/src/run.ts"]) }), ["session-import packages/a/h/src/run.ts:1 SessionJournal"]);
});

test("baseline: allowed findings pass, stale entries are reported", () => {
  const findings = [{ rule: "module-state", file: "f.ts", line: 1, name: "cache", message: "" }, { rule: "symbol", file: "g.ts", line: 2, name: "KEY", message: "" }];
  const { errors, stale } = applyBaseline(findings, [{ rule: "module-state", file: "f.ts", name: "cache", reason: "r" }, { rule: "symbol", file: "gone.ts", name: "X", reason: "r" }]);
  assert.deepEqual(errors.map((item) => item.name), ["KEY"]);
  assert.deepEqual(stale.map((item) => item.file), ["gone.ts"]);
});


test("symbol: Session-owned state and Host resource slots use copy-stable keys", () => {
  const files = [{ file: "packages/a/p/src/state.ts", pkg: "@actspace/p", text: [
    'const SESSION = Symbol("session");',
    'const HOST = Symbol("host");',
    'const SAFE = Symbol.for("actspace.resource");',
    'function connect(journal, lifetime) { journal[SESSION] ??= new Map(); lifetime.use(HOST, create); lifetime.use(SAFE, create); lifetime.use(Symbol("inline"), create); }',
  ].join("\n") }];
  assert.deepEqual(analyze(files).map(item => item.name).sort(), ["HOST", "SESSION", "Symbol"]);
});
