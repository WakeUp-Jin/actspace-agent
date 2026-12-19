import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { createCordisRoot, getService, importArtifactModule, pluginId, publishPluginArtifact } from "@actspace/cordis-adapter";
import { ContextTextRegistry } from "@actspace/context-texts";
import { ContextEngine, requestRecords } from "@actspace/context-engine";
import { apply as applyContextFiles } from "@actspace/context-files/plugin";
import { HarnessControl } from "@actspace/harness-control";
import { apply as applyPrompt, emptyRuntimePromptSource, PROMPT_RUNTIME_SERVICE } from "@actspace/prompt";
import { homePath } from "@actspace/shared";
import { DEFAULT_HARNESS_ENTRIES } from "./default-harness-definition.js";
import { defaultHarnessSharedModules, prepareDefaultHarnessArtifact } from "./default-harness.js";
import { runtimeInstallation } from "./plugin-paths.js";

it("publishes a built-in validator and exposes package Skills across independent module copies", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "default-validator-"));
  const artifactRoot = homePath(dataRoot, "harnessArtifacts");
  const root = await createCordisRoot();
  const texts = new ContextTextRegistry();
  const installation = runtimeInstallation();
  const sharedServices = ["context.texts", "actspace.host.session"];
  root.context.provide?.("context.texts", texts);
  root.context.provide?.("actspace.host.session", { dataRoot });
  const promptSource = emptyRuntimePromptSource();
  root.context.provide?.("actspace.host.prompt", { workspaceRoot: "/", resolveSource: () => promptSource });
  let control: HarnessControl | undefined;
  try {
    const request = await prepareDefaultHarnessArtifact({
      artifactRoot, sourceRoot: installation.defaultHarnessRoot, resolveModule: installation.resolveModule, hostCapabilities: [],
      disabledEntries: DEFAULT_HARNESS_ENTRIES.map(([id]) => id).filter(id => id !== "context-files"),
    });
    const owner = [...request.artifacts.values()].find(artifact => artifact.manifest.plugin.behaviors.some(behavior => behavior.entryId === "context-files"))!;
    const behavior = owner.manifest.plugin.behaviors.find(behavior => behavior.entryId === "context-files")!;
    expect(behavior.contracts?.configValidator).toBe("./context-files-validate.js");
    expect(owner.manifest.files.map(file => file.path)).toContain(behavior.contracts!.configValidator!.slice(2));
    // The Harness contains its own bundled @actspace/skill, while the Host prompt uses the original.
    const bundled = await importArtifactModule(owner, behavior.module) as { apply: unknown };
    expect(bundled.apply).not.toBe(applyContextFiles);
    await root.mount("host-prompt", ({ context }) => applyPrompt(context!), { inject: ["context.texts", "actspace.host.prompt"] });
    const prompt = getService(root.context, PROMPT_RUNTIME_SERVICE)!;

    const sourceRoot = join(dataRoot, "context-source");
    await mkdir(join(sourceRoot, "context"), { recursive: true });
    await writeFile(join(sourceRoot, "context/system.md"), "---\nmode: append\n---\nValidated package rule");
    const skillText = "---\nname: bundle-review\ndescription: Review package files\n---\nRead scripts/check.js first.";
    await mkdir(join(sourceRoot, "context/skills/bundle-review/scripts"), { recursive: true });
    await writeFile(join(sourceRoot, "context/skills/bundle-review/SKILL.md"), skillText);
    await writeFile(join(sourceRoot, "context/skills/bundle-review/scripts/check.js"), "export const check = true;\n");
    const artifact = await publishPluginArtifact({
      sourceRoot, artifactRoot, files: ["context/system.md", "context/skills/bundle-review/SKILL.md", "context/skills/bundle-review/scripts/check.js"], plugin: {
        schemaVersion: 1, pluginId: pluginId("custom.checks"), version: "1", name: "checks", runtimeContract: "actspace.runtime.v2",
        source: { kind: "local-path", reference: "harness-bundle:checks" }, codecs: [], behaviors: [], contributions: { services: [], events: [], contributions: [] },
      },
    });
    control = new HarnessControl({
      context: root.context, dataRoot, artifactRoot, runtimeId: "validator-test", sharedServices,
      builtin: async () => ({ ...request, sharedServices }),
      compatibility: { services: sharedServices.map(id => ({ id, version: 1 })), events: [], sharedModules: await defaultHarnessSharedModules(installation.resolveModule), codecArtifacts: [] },
    });
    await control.initialize();
    expect(control.inspect().blocked).toBe("");
    // Isolate the context file from the package Skill: only the text registry feeds this engine.
    const engine = new ContextEngine({ texts, resolve: request => ({
      request,
      content: { system: { sections: [], modelFacts: [] }, conversation: { entries: [], replaceGeneration: 0 }, supplements: [], tools: [] },
      status: { throughJournalSeq: -1, cycle: 0, paths: [], facts: [], plugins: {} },
    }) });
    const prefix = async (requestId: string) => {
      const context = await engine.getContext({ sessionId: "validator", requestId, routeId: "test", model: "test", options: {} });
      const input = await engine.toLlmInput(context);
      const records = requestRecords(context, input, {}, "test", "test");
      return { messages: input.messages, system: records.systemPrompt.digest, tools: records.tools.digest };
    };
    const before = await prefix("before");
    const selection = (residentLimit: number) => ({
      commit: "context-config", hostDigest: "test", bundles: { checks: artifact.artifactId }, hostEntries: [],
      harnessPatch: { id: "context-config", provenance: "test", operations: [{
        id: "context-files#host", kind: "replace-config" as const, target: "context-files",
        config: { bundles: [{ name: "checks", artifactId: artifact.artifactId }], residentLimit },
      }] },
    });
    expect(await control.applyInPlace(selection(1234), { edit: "valid" })).toMatchObject({ ok: true });
    expect(texts.get("system/bundle/checks")).toBe("Validated package rule");
    const active = await prefix("active");
    expect(JSON.stringify(active.messages)).toContain("Validated package rule");
    expect(active.system).not.toBe(before.system);
    expect(active.tools).toBe(before.tools);
    expect(texts.snapshot().resident.limit).toBe(1234);
    const skill = (await prompt.resolveForTurn("/", "same-turn", false)).skills.get("bundle-review")!;
    expect(skill).toMatchObject({ description: "Review package files", source: "package:checks", path: join(artifact.root, "context/skills/bundle-review/SKILL.md") });
    expect(await readFile(skill.path, "utf8")).toBe(skillText);
    expect(await readFile(join(dirname(skill.path), "scripts/check.js"), "utf8")).toBe("export const check = true;\n");
    expect(await control.applyInPlace(selection(-1), { edit: "invalid" })).toMatchObject({ ok: false, failure: { message: expect.stringContaining("Invalid configuration: context-files") } });
    expect(await prefix("rejected")).toEqual(active);
    expect(texts.snapshot().resident.limit).toBe(1234);
    expect(await control.applyInPlace({ commit: "disabled", hostDigest: "test", bundles: {}, hostEntries: [] }, { edit: "disable" })).toMatchObject({ ok: true });
    expect(await prefix("disabled")).toEqual(before);
    expect((await prompt.resolveForTurn("/", "same-turn", false)).skills.get("bundle-review")).toBeUndefined();
  } finally {
    await control?.close();
    await root.dispose();
    await rm(dataRoot, { recursive: true, force: true });
  }
  // 要建插件产物并加载两份模块，CI 机器忙时会超过默认的 5 秒。
}, 30_000);
