import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { defineBuiltinPluginManifest, importArtifactModule, publishPluginArtifact, verifyPluginArtifact } from "../src/index.js";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "actspace-artifact-")); roots.push(root);
  const sourceRoot = join(root, "source"); await mkdir(sourceRoot);
  const plugin = defineBuiltinPluginManifest({ pluginId: "fixture.artifact", version: "1", name: "fixture", entry: { entryId: "fixture", behavior: "./main.mjs" }, host: { required: [], optional: [] }, frontend: null, contributions: { services: [], tools: [], prompts: [], events: [] } });
  await writeFile(join(sourceRoot, "main.mjs"), 'import { readFile } from "node:fs/promises"; import { value } from "./dep.mjs"; export async function read() { return value + (await import("./dep.mjs")).value + await readFile(new URL("./prompt.txt", import.meta.url), "utf8"); }');
  await writeFile(join(sourceRoot, "dep.mjs"), 'export const value = "old";');
  await writeFile(join(sourceRoot, "prompt.txt"), "resource");
  return { sourceRoot, artifactRoot: join(root, "artifacts"), plugin, files: ["main.mjs", "dep.mjs", "prompt.txt"] };
}
it("fixes static/dynamic dependencies and resources while retaining distinct module paths", async () => {
  const input = await fixture(); const old = await publishPluginArtifact(input);
  await writeFile(join(input.sourceRoot, "dep.mjs"), 'export const value = "new";');
  await writeFile(join(input.sourceRoot, "main.mjs"), 'import { value } from "./dep.mjs"; export const read = () => "new-entry:" + value;');
  await writeFile(join(input.sourceRoot, "prompt.txt"), "changed");
  const next = await publishPluginArtifact(input);
  const a = await importArtifactModule(old, "./main.mjs") as { read(): Promise<string> };
  const b = await importArtifactModule(next, "./main.mjs") as typeof a;
  expect(await a.read()).toBe("oldoldresource"); expect(await b.read()).toBe("new-entry:new");
  expect(old.root).not.toBe(next.root);
});
it("reuses concurrent identical publications and rejects corrupted reuse", async () => {
  const input = await fixture(); const [a, b] = await Promise.all([publishPluginArtifact(input), publishPluginArtifact(input)]);
  expect(a.artifactId).toBe(b.artifactId);
  await writeFile(join(a.root, "dep.mjs"), 'export const value = "tampered";');
  await expect(verifyPluginArtifact(a)).rejects.toThrow("integrity");
  await expect(publishPluginArtifact(input)).rejects.toThrow("integrity");
});
it("only verifies an artifact that is already published, creating nothing under the artifact root", async () => {
  const input = await fixture(); const first = await publishPluginArtifact(input);
  // Creating or removing an entry in a directory sets its modification time to now.
  const past = new Date("2001-01-01T00:00:00Z"); await utimes(input.artifactRoot, past, past);
  expect(await publishPluginArtifact(input)).toEqual(first);
  expect((await stat(input.artifactRoot)).mtime).toEqual(past);
  // A different artifact is still staged and moved into place.
  await writeFile(join(input.sourceRoot, "prompt.txt"), "changed");
  const next = await publishPluginArtifact(input);
  expect(await readFile(join(next.root, "prompt.txt"), "utf8")).toBe("changed");
  expect((await readdir(input.artifactRoot)).sort()).toEqual([first.artifactId, next.artifactId].sort());
});
it("rejects incomplete imports, unapproved externals and nonliteral dynamic imports", async () => {
  const input = await fixture();
  for (const source of ['import "./missing.mjs";', 'import "not-approved";', 'const x = "./dep.mjs"; import(x);']) {
    await writeFile(join(input.sourceRoot, "main.mjs"), source);
    await expect(publishPluginArtifact(input)).rejects.toThrow();
  }
});
it("reads a top-level await as the operator wherever it stands, as Node does", async () => {
  const input = await fixture();
  // With `await` taken for a name, the line after `{}` is a regular expression. Node divides by an import.
  for (const source of ['await\n{}\n/ import("not-approved") / + 1', 'global\n{\n  await\n  {}\n  / import("not-approved") / + 1\n}']) {
    await writeFile(join(input.sourceRoot, "main.mjs"), source);
    await expect(publishPluginArtifact(input)).rejects.toThrow("Unapproved external import not-approved in main.mjs");
  }
  await writeFile(join(input.sourceRoot, "dep.mjs"), 'console.log("dep ran");');
  await writeFile(join(input.sourceRoot, "main.mjs"), 'await\n{}\n/ import("./dep.mjs") / + 1');
  const artifact = await verifyPluginArtifact(await publishPluginArtifact(input));
  // Vitest transforms what a test imports and cannot parse this file. Node can.
  expect(execFileSync(process.execPath, [join(artifact.root, "main.mjs")], { encoding: "utf8" })).toBe("dep ran\n");
});
it("reads a slash after the name `of` and after a class as a division, as Node does", async () => {
  const input = await fixture();
  // A parser that decides from the token before the slash takes each for a regular expression: acorn 8.19 does.
  for (const source of ['var of = 1, x;\nx\nof\n/ import("not-approved") /\n{}', 'await class {}\n/ import("not-approved") /\n{}']) {
    await writeFile(join(input.sourceRoot, "main.mjs"), source);
    await expect(publishPluginArtifact(input)).rejects.toThrow("Unapproved external import not-approved in main.mjs");
  }
});
it("rejects a module with a syntax error, whose imports the parser would have to guess", async () => {
  const input = await fixture();
  // The last two close the function the module is parsed in and open one of their own.
  for (const source of ['const broken = ; import "./dep.mjs";', '}\nimport("./dep.mjs");\n{', '} , async () => { import("./dep.mjs");']) {
    await writeFile(join(input.sourceRoot, "main.mjs"), source);
    await expect(publishPluginArtifact(input)).rejects.toThrow("Syntax error in main.mjs");
  }
  // Node knows newer letters than the parser does. To Node this divides by an import; the parser stops at the
  // letter and takes what follows for a regular expression. A parser that knows the letter finds the import.
  await writeFile(join(input.sourceRoot, "main.mjs"), 'var a\u1c89 = 6, x = a\u1c89 / import("not-approved") / 1');
  await expect(publishPluginArtifact(input)).rejects.toThrow(/^(Syntax error|Unapproved external import not-approved) in main\.mjs$/);
});
it("checks import.defer() and import.source() like import()", async () => {
  const input = await fixture();
  for (const [source, message] of [
    ['import.defer("not-approved");', "Unapproved external import not-approved in main.mjs"],
    ['import.source("not-approved");', "Unapproved external import not-approved in main.mjs"],
    ['import.defer("./missing.mjs");', "Unfixed import ./missing.mjs in main.mjs"],
    ['const name = "./dep.mjs"; import.source(name);', "Non-literal dynamic import in main.mjs"],
  ] as const) {
    await writeFile(join(input.sourceRoot, "main.mjs"), source);
    await expect(publishPluginArtifact(input)).rejects.toThrow(message);
  }
  // `import.meta` is an object: neither calling it nor calling its methods loads a module.
  await writeFile(join(input.sourceRoot, "main.mjs"), 'export const there = import.meta.resolve("not-approved"); export const never = () => import.meta("not-approved"); export const lazy = () => import.defer("./dep.mjs");');
  await verifyPluginArtifact(await publishPluginArtifact(input));
});
it("publishes a module that awaits an object literal at the top level, rewriting each Host reference once", async () => {
  const { artifactHash } = await import("../src/index.js");
  const { pathToFileURL } = await import("node:url");
  const input = await fixture();
  const sharedPath = join(input.sourceRoot, "host.mjs");
  const host = 'export const host = "fixed-host";'; await writeFile(sharedPath, host);
  const shared = { specifier: "host-contract", url: pathToFileURL(sharedPath).href, integrity: artifactHash(host) };
  const main = 'import { host } from "host-contract";\nconst settled = await { then(resolve) { resolve(host); } };\nexport { settled };\nexport * from "host-contract";';
  await writeFile(join(input.sourceRoot, "main.mjs"), main);
  const artifact = await publishPluginArtifact({ ...input, sharedModules: [shared] });
  expect(await readFile(join(artifact.root, "main.mjs"), "utf8")).toBe(main.replaceAll('"host-contract"', JSON.stringify(shared.url)));
  await verifyPluginArtifact(artifact);
  expect(await importArtifactModule(artifact, "./main.mjs")).toMatchObject({ settled: "fixed-host", host: "fixed-host" });
});
it("rejects traversal, symlinks, missing files and unexpected published files", async () => {
  const input = await fixture();
  await expect(publishPluginArtifact({ ...input, files: ["../escape"] })).rejects.toThrow("path");
  await expect(publishPluginArtifact({ ...input, files: [...input.files, "missing"] })).rejects.toThrow();
  await symlink(input.sourceRoot, join(input.sourceRoot, "link.mjs"), "junction");
  await expect(publishPluginArtifact({ ...input, files: [...input.files, "link.mjs"] })).rejects.toThrow("symlink");
  const artifact = await publishPluginArtifact(input);
  await writeFile(join(artifact.root, "extra.mjs"), "");
  await expect(verifyPluginArtifact(artifact)).rejects.toThrow("Unexpected");
  expect(await readFile(join(input.sourceRoot, "prompt.txt"), "utf8")).toBe("resource");
});
it("does not encode editable source locations in content identity", async () => {
  const input = await fixture();
  const a = await publishPluginArtifact({ ...input, plugin: { ...input.plugin, source: { kind: "local-path", reference: "/source/a" } } });
  const b = await publishPluginArtifact({ ...input, plugin: { ...input.plugin, source: { kind: "local-path", reference: "/source/b" } } });
  expect(a.artifactId).toBe(b.artifactId);
});
it("pins explicitly shared Host module entries and checks them again at admission", async () => {
  const input = await fixture();
  const { artifactHash } = await import("../src/index.js");
  const { pathToFileURL } = await import("node:url");
  const sharedPath = join(input.sourceRoot, "host.mjs");
  const source = 'export const host = "fixed-host";'; await writeFile(sharedPath, source);
  await writeFile(join(input.sourceRoot, "main.mjs"), 'import { host } from "host-contract"; export const read = () => host;');
  const artifact = await publishPluginArtifact({ ...input, sharedModules: [{ specifier: "host-contract", url: pathToFileURL(sharedPath).href, integrity: artifactHash(source) }] });
  const module = await importArtifactModule(artifact, "./main.mjs") as { read(): string };
  expect(module.read()).toBe("fixed-host");
  await writeFile(sharedPath, 'export const host = "changed";');
  await expect(verifyPluginArtifact(artifact)).rejects.toThrow("Shared module integrity");
});

it("重新定位不读取源 Host，仍验证产物文件和目标 Host", async () => {
  const { artifactHash, relocatePluginArtifact } = await import("../src/index.js");
  const { pathToFileURL } = await import("node:url");
  const input = await fixture();
  const sourceHost = join(input.sourceRoot, "source-host.mjs");
  const targetHost = join(input.sourceRoot, "target-host.mjs");
  await writeFile(sourceHost, 'export const host = "source";');
  await writeFile(targetHost, 'export const host = "target";');
  const module = async (file: string) => ({ specifier: "host-contract", url: pathToFileURL(file).href, integrity: artifactHash(await readFile(file)) });
  await writeFile(join(input.sourceRoot, "main.mjs"), 'import { host } from "host-contract"; export const read = () => host; export const dynamic = () => import("host-contract");');
  const source = await publishPluginArtifact({ ...input, sharedModules: [await module(sourceHost)] });
  const sharedModules = [await module(targetHost)];
  await rm(sourceHost);
  await expect(verifyPluginArtifact(source)).rejects.toThrow();
  await expect(relocatePluginArtifact(source, { artifactRoot: input.artifactRoot, sharedModules: [] })).rejects.toThrow(/fixture.artifact.*host-contract/);
  const relocated = await relocatePluginArtifact(source, { artifactRoot: input.artifactRoot, sharedModules });
  expect(relocated.artifactId).not.toBe(source.artifactId);
  const loaded = await importArtifactModule(relocated, "./main.mjs") as { read(): string; dynamic(): Promise<{ host: string }> };
  expect(loaded.read()).toBe("target");
  expect((await loaded.dynamic()).host).toBe("target");
  await writeFile(join(source.root, "main.mjs"), 'import "file:///unlisted.mjs";');
  await expect(relocatePluginArtifact(source, { artifactRoot: input.artifactRoot, sharedModules })).rejects.toThrow("integrity");
  await writeFile(targetHost, "changed");
  await expect(verifyPluginArtifact(relocated)).rejects.toThrow("Shared module integrity");
});

it("preserves executable-looking Skill assets as bytes, relocates them unchanged and still checks integrity", async () => {
  const { relocatePluginArtifact } = await import("../src/index.js");
  const input = await fixture();
  const raw = Buffer.from('const target = "unapproved"; require(target); eval("1");\r\n');
  const paths = ["context/skills/check/run.js", "source/context/skills/check/run.js"];
  for (const path of paths) { await mkdir(join(input.sourceRoot, path, ".."), { recursive: true }); await writeFile(join(input.sourceRoot, path), raw); }
  const artifact = await publishPluginArtifact({ ...input, files: [...input.files, ...paths] });
  await verifyPluginArtifact(artifact);
  const relocated = await relocatePluginArtifact(artifact, { artifactRoot: input.artifactRoot, sharedModules: [] });
  for (const path of paths) expect(await readFile(join(relocated.root, path))).toEqual(raw);
  await writeFile(join(artifact.root, paths[0]!), "tampered");
  await expect(verifyPluginArtifact(artifact)).rejects.toThrow("integrity");
  await expect(relocatePluginArtifact(artifact, { artifactRoot: input.artifactRoot, sharedModules: [] })).rejects.toThrow("integrity");
  await writeFile(join(input.sourceRoot, "main.mjs"), raw);
  await expect(publishPluginArtifact(input)).rejects.toThrow();
});
