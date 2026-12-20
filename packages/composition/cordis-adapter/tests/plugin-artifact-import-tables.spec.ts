import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModuleImports, SharedArtifactModule } from "../src/index.js";

// Every parse goes through TypeScript's createSourceFile, so counting its calls counts parses wherever they are made.
// `loads` counts how often TypeScript is evaluated: a static import would evaluate it while the adapter loads.
const compiler = { loads: 0, parses: 0 };
async function countingCompiler() {
  const { default: ts } = await vi.importActual<{ default: typeof import("typescript") }>("typescript");
  compiler.loads += 1;
  return { default: Object.create(ts, { createSourceFile: { value: (...args: Parameters<typeof ts.createSourceFile>) => { compiler.parses += 1; return ts.createSourceFile(...args); } } }) };
}

const roots: string[] = [];
// A fresh module registry stands for a process that has parsed nothing and loaded no compiler yet.
const adapter = () => import("../src/index.js");
beforeEach(() => { vi.resetModules(); vi.doMock("typescript", countingCompiler); compiler.loads = 0; compiler.parses = 0; });
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const DEP = 'export const value = "dep";';
const MAIN = 'import { value } from "./dep.mjs"; export const read = () => value;';

async function fixture(modules: Readonly<Record<string, string>> = { "main.mjs": MAIN, "dep.mjs": DEP }) {
  const root = await mkdtemp(join(tmpdir(), "actspace-import-tables-")); roots.push(root);
  const sourceRoot = join(root, "source"); await mkdir(sourceRoot);
  const { defineBuiltinPluginManifest } = await adapter();
  const plugin = defineBuiltinPluginManifest({ pluginId: "fixture.tables", version: "1", name: "fixture", entry: { entryId: "fixture", behavior: "./main.mjs" }, host: { required: [], optional: [] }, frontend: null, contributions: { services: [], tools: [], prompts: [], events: [] } });
  for (const [file, text] of Object.entries(modules)) await writeFile(join(sourceRoot, file), text);
  return { root, sourceRoot, artifactRoot: join(root, "artifacts"), plugin, files: Object.keys(modules) };
}

/** A Host module `specifier` served from `file`. */
async function hostModule(root: string, specifier: string, file: string): Promise<SharedArtifactModule> {
  const { artifactHash } = await adapter();
  const text = `export const name = ${JSON.stringify(specifier)};`;
  await writeFile(join(root, file), text);
  return { specifier, url: pathToFileURL(join(root, file)).href, integrity: artifactHash(text) };
}

it("parses a module once, however often its bytes are admitted", async () => {
  const { publishPluginArtifact, verifyPluginArtifact } = await adapter();
  const input = await fixture();
  const artifact = await publishPluginArtifact(input);
  expect(compiler.parses).toBe(2);
  await verifyPluginArtifact(artifact);
  await verifyPluginArtifact(await publishPluginArtifact(input));
  expect(compiler.parses).toBe(2);
  // Another build of the plugin keeps dep.mjs: only the changed entry is new.
  await writeFile(join(input.sourceRoot, "main.mjs"), `${MAIN} export const twice = () => value + value;`);
  await verifyPluginArtifact(await publishPluginArtifact(input));
  expect(compiler.parses).toBe(3);
});

it("decides at every admission whether the imports are allowed, from the same table", async () => {
  const { publishPluginArtifact } = await adapter();
  const input = await fixture({ "main.mjs": 'import { name } from "host-contract"; export const read = () => name;' });
  await expect(publishPluginArtifact(input)).rejects.toThrow("Unapproved external import host-contract in main.mjs");
  const host = await hostModule(input.root, "host-contract", "host.mjs");
  const artifact = await publishPluginArtifact({ ...input, sharedModules: [host] });
  expect(await readFile(join(artifact.root, "main.mjs"), "utf8")).toBe(`import { name } from ${JSON.stringify(host.url)}; export const read = () => name;`);
  await expect(publishPluginArtifact({ ...input, files: ["main.mjs", "missing.mjs"] })).rejects.toThrow();
  await expect(publishPluginArtifact(input)).rejects.toThrow("Unapproved external import host-contract in main.mjs");
  expect(compiler.parses).toBe(1);
});

it("admits the text it wrote without parsing it, and relocates it exactly as a process that parses it", async () => {
  // Host imports of different lengths and quote styles among imports that stay as they are; characters that take more
  // bytes than UTF-16 units; CRLF; and a decorator, whose import the rules check after the import it decorates.
  const main = [
    "// 注释 🧩 é",
    "import { name as a } from 'host-a';",
    'import { value } from "./dep.mjs";',
    'export * from "host-long-name/sub/path";',
    'export const lazy = () => [import(`host-a`), import("./dep.mjs"), import("node:fs")];',
    '@(import("host-long-name/sub/path")) export * from "host-a";',
    "export { a, value };",
  ].join("\r\n");
  const written = (a: SharedArtifactModule, long: SharedArtifactModule) => main.replace(/'host-a'|`host-a`|"host-a"/g, JSON.stringify(a.url)).replaceAll('"host-long-name/sub/path"', JSON.stringify(long.url));
  const input = await fixture({ "main.mjs": main, "dep.mjs": DEP });
  const source = [await hostModule(input.root, "host-a", "a.mjs"), await hostModule(input.root, "host-long-name/sub/path", "a-long-file-name.mjs")] as const;
  const target = [await hostModule(input.root, "host-a", "another-host-a.mjs"), await hostModule(input.root, "host-long-name/sub/path", "l.mjs")] as const;
  const { publishPluginArtifact, relocatePluginArtifact, verifyPluginArtifact } = await adapter();

  const published = await publishPluginArtifact({ ...input, sharedModules: source });
  expect(await readFile(join(published.root, "main.mjs"), "utf8")).toBe(written(...source));
  const relocated = await relocatePluginArtifact(published, { artifactRoot: join(input.root, "warm"), sharedModules: target });
  expect(await readFile(join(relocated.root, "main.mjs"), "utf8")).toBe(written(...target));
  await verifyPluginArtifact(relocated);
  expect((await relocatePluginArtifact(relocated, { artifactRoot: input.artifactRoot, sharedModules: source })).artifactId).toBe(published.artifactId);
  // Only the two source files were parsed: not the published text, the restored text or the relocated text.
  expect(compiler.parses).toBe(2);

  vi.resetModules();
  const parsing = await adapter();
  const parsed = await parsing.relocatePluginArtifact(published, { artifactRoot: join(input.root, "cold"), sharedModules: target });
  expect(compiler.parses).toBe(4);
  expect(parsed.artifactId).toBe(relocated.artifactId);
  expect(await readFile(join(parsed.root, "main.mjs"), "utf8")).toBe(written(...target));
});

it("remembers that a module has a syntax error, and refuses it again without parsing", async () => {
  const { publishPluginArtifact } = await adapter();
  const input = await fixture({ "main.mjs": "const broken = ; import { name } from 'host-contract'; export { name };" });
  const host = await hostModule(input.root, "host-contract", "host.mjs");
  await expect(publishPluginArtifact({ ...input, sharedModules: [host] })).rejects.toThrow("Syntax error in main.mjs");
  await expect(publishPluginArtifact({ ...input, sharedModules: [host] })).rejects.toThrow("Syntax error in main.mjs");
  expect(compiler.parses).toBe(1);

  // No `/` closes the regular expression. A parser that goes on ends it at `]` and finds an import of host-contract,
  // then a template up to the last backtick. With that specifier a file URL, the URL's first `/` would close the
  // regular expression and its `//` start a comment that takes the first backtick: the second line is an import.
  await writeFile(join(input.sourceRoot, "main.mjs"), "let x = /a] ; import h from 'host-contract'; `\nimport \"not-approved\"; // `\nexport { x };");
  await expect(publishPluginArtifact({ ...input, sharedModules: [host] })).rejects.toThrow("Syntax error in main.mjs");
  expect(compiler.parses).toBe(2);
});

it("parses a module with a top-level await once, and admits the text it wrote without parsing it", async () => {
  const { publishPluginArtifact, scanModuleImports, verifyPluginArtifact } = await adapter();
  // TypeScript parses a module file like this one twice, with `await` first a name and then the operator, and
  // keeps statements of both passes: the import() twice, or the lines after `await` as statements of their own.
  const awaited = 'import { name } from "host-contract";\nawait\n{}\n/ 1 /\nimport("./dep.mjs")\nexport { name };\nexport * from "host-contract";';
  const input = await fixture({ "main.mjs": awaited, "dep.mjs": DEP });
  const host = await hostModule(input.root, "host-contract", "host.mjs");
  const artifact = await publishPluginArtifact({ ...input, sharedModules: [host] });
  expect(await readFile(join(artifact.root, "main.mjs"), "utf8")).toBe(awaited.replaceAll('"host-contract"', JSON.stringify(host.url)));
  await verifyPluginArtifact(artifact);
  // main.mjs and dep.mjs. The text with the URLs in it is not parsed.
  expect(compiler.parses).toBe(2);
  const at = awaited.indexOf('"./dep.mjs"'), again = awaited.lastIndexOf('"host-contract"');
  expect(await scanModuleImports(awaited)).toEqual({ imports: [["host-contract", 21, 36], ["./dep.mjs", at, at + 11], ["host-contract", again, again + 15]] });
  expect(await scanModuleImports('export const dep = await import("./dep.mjs");')).toEqual({ imports: [["./dep.mjs", 32, 43]] });
});

it("uses a table made ahead of time instead of parsing, only for the bytes it was made from", async () => {
  const input = await fixture();
  const reference = await (await adapter()).publishPluginArtifact(input);
  vi.resetModules();
  const { artifactHash, publishPluginArtifact, scanModuleImports } = await adapter();
  const table = async (text: string): Promise<Record<string, ModuleImports>> => ({ [artifactHash(text)]: await scanModuleImports(text) });
  const host = await hostModule(input.root, "host-contract", "host.mjs");
  const rejected = { missing: 'import "./missing.mjs";', unapproved: 'import "not-approved";', dynamic: 'const name = "./dep.mjs"; import(name);', forbidden: 'import { name } from "host-contract"; export const load = () => require(name);' };
  const moduleImports = { ...await table(MAIN), ...await table(DEP), ...await table(rejected.missing), ...await table(rejected.unapproved), ...await table(rejected.dynamic), ...await table(rejected.forbidden) };
  compiler.parses = 0;

  expect((await publishPluginArtifact({ ...input, moduleImports })).artifactId).toBe(reference.artifactId);
  // A table lists a module's imports. Whether each one is allowed is still decided here, and a module whose table
  // names something no artifact may contain is refused, also when it imports a Host module.
  for (const [text, message] of [[rejected.missing, "Unfixed import ./missing.mjs in main.mjs"], [rejected.unapproved, "Unapproved external import not-approved in main.mjs"], [rejected.dynamic, "Non-literal dynamic import in main.mjs"], [rejected.forbidden, "Unsupported dynamic code in main.mjs"]] as const) {
    await writeFile(join(input.sourceRoot, "main.mjs"), text);
    await expect(publishPluginArtifact({ ...input, sharedModules: [host], moduleImports })).rejects.toThrow(message);
  }
  expect(compiler.parses).toBe(0);

  // Other bytes under the same name have no table, so they are parsed.
  await writeFile(join(input.sourceRoot, "main.mjs"), MAIN);
  await writeFile(join(input.sourceRoot, "dep.mjs"), 'export const value = "changed";');
  expect((await publishPluginArtifact({ ...input, moduleImports })).artifactId).not.toBe(reference.artifactId);
  expect(compiler.parses).toBe(1);
});

it("does not load TypeScript until a module has to be parsed", async () => {
  const { artifactHash, publishPluginArtifact, verifyPluginArtifact } = await adapter();
  const input = await fixture();
  const start = MAIN.indexOf('"./dep.mjs"');
  const moduleImports: Record<string, ModuleImports> = { [artifactHash(MAIN)]: { imports: [["./dep.mjs", start, start + '"./dep.mjs"'.length]] }, [artifactHash(DEP)]: { imports: [] } };
  await verifyPluginArtifact(await publishPluginArtifact({ ...input, moduleImports }));
  expect(compiler).toEqual({ loads: 0, parses: 0 });
  await writeFile(join(input.sourceRoot, "dep.mjs"), 'export const value = "parsed";');
  await publishPluginArtifact({ ...input, moduleImports });
  expect(compiler).toEqual({ loads: 1, parses: 1 });
});

it("keeps at most 1024 tables and drops the one used longest ago, whose module is parsed again when it is next admitted", async () => {
  const { publishPluginArtifact, verifyPluginArtifact } = await adapter();
  const pair = (mark: string) => fixture({ "main.mjs": `${MAIN} // ${mark}`, "dep.mjs": `${DEP} // ${mark}` });
  const kept = await publishPluginArtifact(await pair("kept"));
  const dropped = await publishPluginArtifact(await pair("dropped"));
  await publishPluginArtifact(await fixture(Object.fromEntries(Array.from({ length: 1020 }, (_, index) => [index === 0 ? "main.mjs" : `m${index}.mjs`, `export const value = ${index};`]))));
  expect(compiler.parses).toBe(1024);
  // All 1024 places are taken. `kept` is admitted again, so two more modules push out `dropped`, which is now the one used longest ago.
  await verifyPluginArtifact(kept);
  await publishPluginArtifact(await pair("two more"));
  await verifyPluginArtifact(kept);
  expect(compiler.parses).toBe(1024 + 2);
  await verifyPluginArtifact(dropped);
  expect(compiler.parses).toBe(1024 + 2 + 2);
});

it("lists a module's imports with the place of each specifier, up to the first thing no artifact may contain", async () => {
  const { scanModuleImports } = await adapter();
  const text = 'import a from "x"; import "y"; export * from \'z\'; export { b } from "w"; const c = () => import(`v`);';
  const table = await scanModuleImports(text);
  expect(table.imports.map(([name, start, end]) => [name, text.slice(start, end)])).toEqual([["x", '"x"'], ["y", '"y"'], ["z", "'z'"], ["w", '"w"'], ["v", "`v`"]]);
  expect(table).toEqual({ imports: table.imports });
  expect(await scanModuleImports('import "x"; require("y"); import "z";')).toEqual({ imports: [["x", 7, 10]], rejected: "Unsupported dynamic code" });
  expect(await scanModuleImports('eval("1");')).toEqual({ imports: [], rejected: "Unsupported dynamic code" });
  expect(await scanModuleImports("import(name);")).toEqual({ imports: [], rejected: "Non-literal dynamic import" });
  expect(await scanModuleImports('import("a", {});')).toEqual({ imports: [], rejected: "Non-literal dynamic import" });
  expect(await scanModuleImports("export * from name;")).toEqual({ imports: [], rejected: "Unsupported module specifier" });
  // A syntax error: nothing is listed, not even the imports before it.
  expect(await scanModuleImports('import "x"; const broken = ; import "y";')).toEqual({ imports: [], rejected: "Syntax error" });
  // `#!` is a comment only as the first characters of the file.
  expect(await scanModuleImports('#!/usr/bin/env node\nimport "x";')).toEqual({ imports: [["x", 27, 30]] });
  expect(await scanModuleImports('\ufeff#!/usr/bin/env node\nimport "x";')).toEqual({ imports: [["x", 28, 31]] });
  expect(await scanModuleImports('\n#!/usr/bin/env node\nimport "x";')).toEqual({ imports: [], rejected: "Syntax error" });
  expect(await scanModuleImports("")).toEqual({ imports: [] });
  expect(await scanModuleImports('import "x"; // the last line is a comment')).toEqual({ imports: [["x", 7, 10]] });
});
