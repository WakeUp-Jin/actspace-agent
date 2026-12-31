import { expect, it } from "vitest";
import { ContextTextRegistry } from "../../../context-texts/src/registry.js";
import { ContextTextHub } from "../../../context-texts/src/hub.js";
import { ToolRegistry } from "../../../../core/tool-runtime/src/registry.js";
import { applyContextTexts } from "../apply-texts.js";
import { ContextEngine } from "../engine.js";
import type { Context } from "../types.js";
import { TEXTS } from "../texts.js";
import { describeContextContent } from "../content-manifest.js";
import { requestRecords } from "../request-snapshot.js";
import { describeRequestSystemPrompt, describeRequestTools } from "@actspace/shared";
const request = { sessionId: "s", requestId: "r", routeId: "route", model: "m", options: {} };
const fixture = (): Context => ({ request, content: { system: { sections: [
  { id: "rule", owner: "rules", order: 20, content: { title: "Keep title", content: "Rule" }, entry: { id: "system/rule" } },
  { id: "unknown", owner: "custom", order: 30, content: "Unregistered" },
  { id: "wrapped", owner: "plugin", order: 40, content: '<side-chat version="1">\nBody\n</side-chat>', entry: { id: "system/wrapped" } },
], modelFacts: [] }, tools: [], conversation: { replaceGeneration: 0, entries: [] }, supplements: [] }, status: { throughJournalSeq: -1, cycle: 0, paths: [], facts: [], plugins: {} } });
function setup() {
  const texts = new ContextTextRegistry();
  for (const [id, text] of [["system/rule", "Rule"], ["system/wrapped", "Body"]]) texts.register({ id, text, variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
  for (const entry of TEXTS) texts.register(entry);
  return texts;
}
it("keeps requests byte-for-byte identical without context files, and repeated inputs stable", async () => {
  const raw = fixture(), texts = setup();
  const before = new ContextEngine({ resolve: () => raw });
  const after = new ContextEngine({ resolve: () => raw, texts });
  const expected = JSON.stringify(await before.toLlmInput(await before.getContext(request)));
  expect(JSON.stringify(await after.toLlmInput(await after.getContext(request)))).toBe(expected);
  expect(JSON.stringify(await after.toLlmInput(await after.getContext(request)))).toBe(expected);
});
/** The Host registers the shared defaults once; the Harness registers its own rows (V1-02 §5). */
function setupHub(harnessIds: readonly string[]) {
  const hub = new ContextTextHub();
  const host = hub.host();
  for (const entry of TEXTS) host.register(entry);
  const harnesses = new Map(harnessIds.map(id => [id, hub.harness(id)] as const));
  for (const texts of harnesses.values()) for (const [id, text] of [["system/rule", "Rule"], ["system/wrapped", "Body"]]) texts.register({ id, text, variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
  return { hub, host, harnesses };
}
it("only the base Harness present: the request is byte-for-byte the one a single registry builds", async () => {
  const raw = fixture();
  const single = new ContextEngine({ resolve: () => raw, texts: setup() });
  const { harnesses, host } = setupHub(["main"]);
  const viaHub = new ContextEngine({ resolve: () => raw, texts: harnesses.get("main")! });
  const expected = JSON.stringify(await single.toLlmInput(await single.getContext(request)));
  expect(JSON.stringify(await viaHub.toLlmInput(await viaHub.getContext(request)))).toBe(expected);
  // The Host reads the base Harness's table.
  const viaHost = new ContextEngine({ resolve: () => raw, texts: host });
  expect(JSON.stringify(await viaHost.toLlmInput(await viaHost.getContext(request)))).toBe(expected);
});
it("two Harnesses with different context files each send their own text; the Host reads main's", async () => {
  const raw = fixture();
  const { harnesses, host } = setupHub(["main", "agt_worker"]);
  const bundle = (text: string) => [{ name: "bundle", order: 0, files: [{ entryId: "system/rule", path: "context/system/rule.md", mode: "append" as const, text }] }];
  harnesses.get("main")!.registerBundles(bundle("Main extra"));
  harnesses.get("agt_worker")!.registerBundles(bundle("Worker extra"));
  const system = async (texts: Parameters<typeof applyContextTexts>[1]) => JSON.stringify(applyContextTexts(raw, texts).content.system.sections.find(section => section.id === "rule")!.content);
  expect(await system(harnesses.get("main")!)).toContain("Main extra");
  expect(await system(harnesses.get("agt_worker")!)).toContain("Worker extra");
  expect(await system(harnesses.get("agt_worker")!)).not.toContain("Main extra");
  expect(await system(host)).toContain("Main extra");
});
it("uses the current Space guidance once when the loaded agent bundle still has an older copy", () => {
  const texts = setup();
  const id = "system/bundle/agent-context";
  texts.registerBundles([{ name: "agent-context", order: 0, files: [
    { entryId: id, path: "context/system.md", mode: "append", text: "Old" },
  ] }]);
  const ctx = fixture();
  const system = { ...ctx.content.system, sections: [{ id, owner: "actspace.space-tools", order: 6000, content: "New" }] };
  const result = applyContextTexts({ ...ctx, content: { ...ctx.content, system } }, texts);
  expect(result.content.system.sections.map(section => section.content)).toEqual(["New"]);
});
it("replaces only rule bodies, keeps wrappers and unknown sections, removes empty sections and appends bundle system text last", () => {
  const texts = setup();
  texts.registerBundles([{ name: "bundle", order: 0, files: [
    { entryId: "system/rule", path: "context/system/rule.md", mode: "append", text: "Extra" },
    { entryId: "system/wrapped", path: "context/system/wrapped.md", mode: "append", text: "Wrapped extra" },
    { entryId: "system/bundle/bundle", path: "context/system.md", mode: "append", text: "Last" },
  ] }]);
  const context = applyContextTexts(fixture(), texts);
  expect(context.content.system.sections[0]!.content).toEqual({ title: "Keep title", content: "Rule\n\nExtra" });
  expect(context.content.system.sections[1]!.content).toBe("Unregistered");
  expect(context.content.system.sections[2]!.content).toBe('<side-chat version="1">\nBody\n\nWrapped extra\n</side-chat>');
  expect(context.content.system.sections.at(-1)).toMatchObject({ id: "system/bundle/bundle", owner: "actspace.context-system", content: "Last" });
  expect(context.content.system.sections[0]!.provenance).toEqual({ contextTexts: [{ bundle: "bundle", mode: "append" }] });
  const detail = texts.entry("system/rule")!;
  texts.registerBundles([{ name: "empty", order: 0, files: [{ entryId: "system/rule", path: "context/system/rule.md", mode: "replace", base: detail.defaultDigest, text: "" }] }]);
  expect(applyContextTexts(fixture(), texts).content.system.sections.map(section => section.id)).not.toContain("rule");
});
it("registers and rewrites frozen tool and nested array descriptions without changing execution digest", async () => {
  const texts = setup(), registry = new ToolRegistry(texts);
  const handle = registry.register({ definition: { abiVersion: 2, pluginId: "test", name: "present", definitionVersion: 1, description: "Original", inputSchema: { type: "object", properties: { files: { type: "array", description: "Files", items: { type: "object", properties: { path: { type: "string", description: "Path" } } } } } }, effects: [], modes: ["agent"], concurrency: "read-only", sensitiveArgumentPaths: [], resultSchemaVersion: 1 }, executor: { execute: async () => ({ content: "" }) } as never });
  const definition = registry.listDefinitions()[0]!;
  texts.registerBundles([{ name: "bundle", order: 0, files: [
    { entryId: "tool/present/description", path: "context/tool/present/description.md", mode: "append", text: "Extra" },
  ] }, { name: "params", order: 1, files: [
    { entryId: "tool/present/params/files.path", path: "context/tool/present/params/files.path.md", mode: "append", text: "Nested" },
  ] }]);
  const raw = fixture();
  const tools = [{ name: definition.name, definitionVersion: definition.definitionVersion, definitionDigest: definition.definitionDigest, description: definition.description, inputSchema: definition.inputSchema as never }];
  const applied = applyContextTexts({ ...raw, content: { ...raw.content, tools } }, texts);
  const output = applied.content.tools[0]!;
  expect(output.description).toBe("Original\n\nExtra");
  expect(JSON.stringify(output.inputSchema)).toContain("Path\\n\\nNested");
  expect(output.definitionDigest).toBe(definition.definitionDigest);
  const modifiedBy = [{ bundle: "bundle", mode: "append" }, { bundle: "params", mode: "append" }];
  expect(output.provenance).toEqual({ contextTexts: modifiedBy });
  expect(describeContextContent(applied).manifest.entries.find(entry => entry.bucket === "tools")?.modifiedBy).toEqual(modifiedBy);
  const engine = new ContextEngine({ resolve: () => raw });
  const input = await engine.toLlmInput(applied);
  const { provenance: _provenance, ...expectedTool } = output;
  expect(JSON.stringify(input.tools)).toBe(JSON.stringify([expectedTool]));
  const recorded = requestRecords(applied, input, {}, "composition", "host");
  expect(describeRequestTools(recorded.tools)[0]?.modifiedBy).toEqual(modifiedBy);
  expect(definition.description).toBe("Original");
  expect(Object.isFrozen(definition.inputSchema)).toBe(true);
  expect(JSON.stringify(applyContextTexts({ ...raw, content: { ...raw.content, tools } }, texts).content.tools[0])).toBe(JSON.stringify(output));
  handle.beginDrain();
  expect(texts.entry("tool/present/params/files.path")).toBeUndefined();
  // A completed Step reconciles its captured definitions after a tool unloads mid-Step.
  expect(texts.entry("tool/present/description")).toBeUndefined();
  expect(() => texts.get("tool/present/description")).toThrow("Unknown context text");
  const captured = { ...raw, content: { ...raw.content, tools } };
  expect(applyContextTexts(captured, texts).content.tools).toEqual(tools);
  expect(definition.description).toBe("Original");
});

it("marks parameter-only changes and deduplicates a bundle's contribution across descriptions", () => {
  const texts = setup();
  const tools = [{ name: "test", definitionVersion: 1, definitionDigest: "digest", description: "Tool", inputSchema: { type: "object", properties: { one: { description: "One" }, two: { description: "Two" } } } }];
  const files = ["one", "two"].map(name => {
    const entryId = `tool/test/params/${name}`;
    texts.register({ id: entryId, text: name, variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
    return { entryId, path: `context/${entryId}.md`, mode: "append" as const, text: "Extra" };
  });
  texts.registerBundles([{ name: "params", order: 0, files }]);
  const raw = fixture();
  const context = applyContextTexts({ ...raw, content: { ...raw.content, tools } }, texts);
  expect(describeContextContent(context).manifest.entries.find(entry => entry.bucket === "tools")?.modifiedBy).toEqual([{ bundle: "params", mode: "append" }]);
});

it("marks catalog provenance, preserves message bodies and still reads legacy selected Skill sections", async () => {
  const texts = setup();
  const original = "Original Skill";
  texts.register({ id: "skills/replaced", text: original, variables: [], resident: true, owner: { kind: "builtin", pluginId: "skills" } });
  texts.registerBundles([{ name: "skills", order: 0, files: [], skills: [
    { entryId: "skills/added", path: "context/skills/added/SKILL.md", text: "New Skill", description: "New" },
    { entryId: "skills/replaced", path: "context/skills/replaced/SKILL.md", text: "Replacement", description: "Replacement", base: texts.entry("skills/replaced")!.defaultDigest },
    { entryId: "skills/project", path: "context/skills/project/SKILL.md", text: "Shadowed", description: "Shadowed" },
  ] }]);
  const skills = [{ id: "added", source: "package:skills", content: "New Skill" }, { id: "replaced", source: "package:skills", content: "Replacement" }, { id: "project", source: "project", content: "Project wins" }];
  const raw = fixture();
  const input: Context = { ...raw, content: { ...raw.content, system: { sections: [{ id: "core/selected-skills", owner: "actspace.context-skills", order: 0, content: skills }], modelFacts: [skills], modelFactSources: [{ id: "core/skills-catalog", owner: "actspace.context-skills" }] } } };
  const body = { id: "core/selected-skills:1", owner: "actspace.context-skills", text: JSON.stringify(skills), afterEventSeq: 1, sourceEventSeq: 2 };
  const current = applyContextTexts({ ...input, content: { ...input.content, system: { ...input.content.system, sections: [] }, supplements: [body] } }, texts);
  expect(current.content.supplements).toEqual([body]);
  expect(current.content.system.sections).toEqual([]);
  expect(describeContextContent(current).manifest.entries.filter(entry => entry.bucket === "skills")).toHaveLength(3);
  expect(current.content.system.modelFactSources?.[0].provenance).toMatchObject({ contextTextsBySkill: {
    added: [{ bundle: "skills", mode: "skill-add" }], replaced: [{ bundle: "skills", mode: "skill-replace" }],
  } });
  const applied = applyContextTexts(input, texts);
  const entries = describeContextContent(applied).manifest.entries.filter(entry => entry.bucket === "skills");
  expect(entries).toHaveLength(6);
  for (const entry of entries) {
    expect(entry.modifiedBy).toEqual(entry.title === "project" ? undefined : [{ bundle: "skills", mode: entry.title === "added" ? "skill-add" : "skill-replace" }]);
  }
  expect(applied.content.system.sections[0]!.provenance).toMatchObject({ contextTexts: [{ bundle: "skills", mode: "skill-add" }, { bundle: "skills", mode: "skill-replace" }] });
  expect(applied.content.system.modelFacts).toBe(input.content.system.modelFacts);
  const engine = new ContextEngine({ resolve: () => input });
  const llmInput = await engine.toLlmInput(applied);
  expect(JSON.stringify(llmInput)).toBe(JSON.stringify(await engine.toLlmInput(input)));
  const recorded = requestRecords(applied, llmInput, {}, "composition", "host");
  expect(describeRequestSystemPrompt(recorded.systemPrompt).filter(entry => entry.bucket === "skills").map(entry => entry.modifiedBy)).toEqual(entries.map(entry => entry.modifiedBy));
});
