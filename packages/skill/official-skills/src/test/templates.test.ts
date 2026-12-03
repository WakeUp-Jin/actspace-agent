import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StartupSelection } from "@actspace/boot";
import { composeRuntime, resolveHarnessPatch } from "@actspace/composition";
import { apply as applyTexts } from "@actspace/context-texts/plugin";
import {
  artifactHash, createCordisRoot, entryId, pluginId, publishPluginArtifact, serviceId, verifyPluginArtifact,
  type CordisRootHandle, type PluginArtifact, type SharedArtifactModule,
} from "@actspace/cordis-adapter";
import { HarnessControl, type HarnessControlOptions } from "@actspace/harness-control";
import { buildBundle, checkImports, checkTypes, readBundleSources } from "@actspace/plugin-manager";
import {
  changedEntries, checkComposition, classifyEffective, readBundleFolder, resolveComposition, type CheckCompositionInput,
} from "@actspace/harness-repo";
import type { ToolExecutionContext, ToolRuntimeService } from "@actspace/tool-runtime";
import { actspaceDocsRoot } from "../index.js";

/**
 * T4.7: the `tool-bundle` template is a working plugin bundle. It passes the five checks an edit goes through
 * (imports, types, composition, composition check, build), then loads into a Harness tree that has the real
 * tool runtime, and its tool answers a call.
 */
const RUNTIME = fileURLToPath(new URL("../../../../core/runtime/", import.meta.url));
const TYPES_ROOT = join(RUNTIME, "dist/plugin-types");
const TEMPLATE = join(actspaceDocsRoot, "templates/tool-bundle");
const PREFIX = "bundles/tool-bundle/";

const dirs: string[] = [];
const roots: CordisRootHandle[] = [];
const controls: HarnessControl[] = [];
afterAll(async () => {
  for (const control of controls.splice(0)) await control.close();
  for (const root of roots.splice(0)) await root.dispose();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});
async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** The Host's shared-module list, as the generated file lists it, resolved from the runtime package like the Host does. */
async function sharedModules(): Promise<{ specifiers: string[]; modules: SharedArtifactModule[] }> {
  const text = await readFile(join(RUNTIME, "src/harness/shared-modules.generated.ts"), "utf8");
  const specifiers = [...text.matchAll(/specifier: "([^"]+)"/g)].map(match => match[1]!);
  const require = createRequire(join(RUNTIME, "package.json"));
  const modules: SharedArtifactModule[] = [];
  for (const specifier of specifiers) {
    let file: string;
    try { file = require.resolve(specifier); } catch { continue; }
    modules.push({ specifier, url: pathToFileURL(file).href, integrity: artifactHash(await readFile(file)) });
  }
  return { specifiers, modules };
}

/** The built-in Harness of this test: one plugin that runs the real tool runtime and provides `tools.runtime`. */
async function builtinHarness(root: string, artifactRoot: string, shared: SharedArtifactModule[]) {
  const toolRuntime = shared.find(item => item.specifier === "@actspace/tool-runtime");
  if (!toolRuntime) throw new Error("@actspace/tool-runtime is not in the shared module list");
  const sourceRoot = join(root, "src-tools-runtime");
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, "plugin.js"), `import { apply as applyTools } from "@actspace/tool-runtime";\nexport function apply(ctx, config) { applyTools(ctx, config); }\n`);
  const provides = ["tools.runtime", "tools.runtime.types", "actspace.host-writable-roots"];
  const artifact = await publishPluginArtifact({
    sourceRoot, artifactRoot, files: ["plugin.js"], sharedModules: [toolRuntime],
    plugin: {
      schemaVersion: 1, pluginId: pluginId("actspace.tools.runtime"), version: "1", name: "tools-runtime", runtimeContract: "actspace.runtime.v2",
      source: { kind: "builtin", reference: "builtin:tools-runtime" }, codecs: [],
      behaviors: [{
        entryId: entryId("tools-runtime"), module: "./plugin.js", required: true, enabled: true, config: {}, host: { required: [], optional: [] }, frontend: null,
        provides: provides.map(serviceId), injects: [serviceId("context.texts")],
        contracts: { services: { provides: provides.map(id => ({ id, version: 1 })), requires: [{ id: "context.texts", version: 1 }] }, events: { provides: [], requires: [] } },
      }],
      contributions: { services: provides, events: [], contributions: [] },
    },
  });
  const composed = composeRuntime({
    profile: { id: "main", runtimeContract: "actspace.runtime.v2", orderedBundleIds: ["builtin"] },
    bundles: [{ id: "builtin", version: "1", provenance: "test", manifests: [artifact.manifest.plugin] }],
    hostCapabilities: [],
  });
  // Entries carry their artifact id, as the running composition does; an edit is compared against that.
  const composition = resolveHarnessPatch(composed, { id: "builtin", provenance: "test", operations: [] }, [artifact]);
  return { artifact, composition };
}

/** 错误连同它的原因链，断言失败时能看到真正的原因。 */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message} <- ${describeError(error.cause)}`;
}

let modules: SharedArtifactModule[] = [];
let specifiers: string[] = [];
beforeAll(async () => {
  if (!existsSync(join(TYPES_ROOT, "tsconfig.json"))) throw new Error(`${RUNTIME}dist 不完整：先运行 pnpm --filter @actspace/runtime build。`);
  ({ specifiers, modules } = await sharedModules());
});

describe("templates/tool-bundle", () => {
  it("imports only what the shared module list offers, and type-checks against the declarations", async () => {
    expect(specifiers).toContain("@actspace/plugin-sdk");
    expect(checkImports(await readBundleSources(TEMPLATE, PREFIX), specifiers, PREFIX)).toEqual([]);
    expect(await checkTypes(TEMPLATE, TYPES_ROOT, PREFIX)).toEqual([]);
  }, 60_000);

  it("resolves into the composition, checks, builds, loads into a Harness tree, and its tool answers a call", async () => {
    const root = await tempDir("actspace-template-");
    const artifactRoot = join(root, "artifacts");
    const builtin = await builtinHarness(root, artifactRoot, modules);
    const host: CheckCompositionInput["host"] = { services: [{ id: "context.texts", version: 1 }], events: [], sharedModules: modules, codecArtifacts: [] };
    const base: CheckCompositionInput["base"] = { composition: builtin.composition, artifacts: [builtin.artifact] };

    // Read the folder the way an edit's submit does.
    const read = await readBundleFolder(TEMPLATE);
    if (!read.ok) throw new Error(JSON.stringify(read.failures, null, 2));
    const bundles = new Map([["tool-bundle", read.value]]);
    const profile = { bundles: ["tool-bundle"], overrides: [] };
    const builtinIds = { harness: ["tools-runtime"], host: [] };

    const resolved = resolveComposition({ builtin: builtinIds, profile, bundles });
    if (!resolved.ok) throw new Error(JSON.stringify(resolved.failures, null, 2));
    expect(resolved.value.custom).toEqual([expect.objectContaining({ entryId: "word-count", bundle: "tool-bundle", side: "harness", kind: "insert" })]);
    const checked = checkComposition({ base, patches: resolved.value, host });
    if (!checked.ok) throw new Error(JSON.stringify(checked.failures, null, 2));
    const changes = changedEntries(base.composition.entries, checked.composition.entries);
    expect(changes).toEqual([{ entryId: "word-count", side: "harness", change: "added" }]);
    const timing = classifyEffective(changes, { before: base.composition.entries, after: checked.composition.entries, kernelEntries: new Set(["tools-runtime"]), contextSourceEntries: new Set(), selfEntries: new Set() });
    expect(timing.effective).toBe("next-step");

    const built = await buildBundle({ bundleRoot: TEMPLATE, sharedModules: modules, artifactRoot });
    if (!built.ok) throw new Error(JSON.stringify(built.failures, null, 2));
    expect((await verifyPluginArtifact(built.artifact)).manifest.plugin.pluginId).toBe("custom.tool-bundle");
    expect(built.artifact.manifest.sharedModules.map(item => item.specifier)).toContain("@actspace/plugin-sdk");

    // The artifact the build made goes into the patch, so the Harness loads exactly what was built.
    const final = resolveComposition({ builtin: builtinIds, profile, bundles, artifacts: new Map<string, PluginArtifact>([["tool-bundle", built.artifact]]) });
    if (!final.ok) throw new Error(JSON.stringify(final.failures, null, 2));
    const selection: StartupSelection = { commit: "template", hostDigest: built.hostDigest, bundles: { "tool-bundle": built.artifact.artifactId }, hostEntries: [], harnessPatch: final.value.harness };

    const cordis = await createCordisRoot();
    roots.push(cordis);
    applyTexts(cordis.context);
    const diagnostics: unknown[] = [];
    const options: HarnessControlOptions = {
      context: cordis.context, dataRoot: root, artifactRoot, runtimeId: "template-test",
      compatibility: host, sharedServices: ["context.texts"],
      onDiagnostic: (error) => diagnostics.push(error),
      builtin: async () => ({ composition: builtin.composition, artifacts: new Map([[builtin.artifact.manifest.plugin.pluginId, builtin.artifact]]), sharedServices: ["context.texts"] }),
    };
    const control = new HarnessControl({ ...options, launch: { level: "builtin" } });
    controls.push(control);
    await control.initialize();
    expect(diagnostics.map(describeError)).toEqual([]);

    // Apply the way the edit's timing says: in place for `next-step`, as a swap otherwise.
    const apply = control.applyInPlace.bind(control);
    const applied = await apply(selection, { edit: "template" });
    if (!applied.ok) throw new Error(JSON.stringify(applied.failure, null, 2));

    const lease = await control.acquire("main");
    try {
      const tools = lease.getService<ToolRuntimeService>("tools.runtime")!;
      expect(tools.registry.listDefinitions().map(definition => definition.name)).toEqual(["word_count"]);
      const registration = tools.registry.capture("word_count");
      expect(registration.definition).toMatchObject({ pluginId: "custom.tool-bundle", modes: ["agent"], concurrency: "exclusive" });
      expect(await registration.permission.evaluate({ text: "x" }, [], { mode: "default", workspaceRoot: root, hostCapabilities: [] })).toEqual({ kind: "allow" });
      const context = {} as ToolExecutionContext;
      expect(await registration.executor.execute({ text: "hello world\nbye" }, context)).toEqual({
        status: "completed",
        modelOutput: [{ type: "text", text: "字符数 15，词数 3，行数 2" }],
        summary: "字符数 15，词数 3，行数 2",
      });
      expect(await registration.executor.execute({ text: 42 as never }, context)).toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENT", retryable: false } });
    } finally { await lease.release(); }

    // Taking the bundle out again removes the tool.
    const removed = await apply({ ...selection, bundles: {}, harnessPatch: { id: "custom-bundles", provenance: "harness-repo", operations: [] } }, { edit: "template-remove" });
    if (!removed.ok) throw new Error(JSON.stringify(removed.failure, null, 2));
    const after = await control.acquire("main");
    try { expect(after.getService<ToolRuntimeService>("tools.runtime")!.registry.listDefinitions()).toEqual([]); }
    finally { await after.release(); }
  }, 120_000);
});
