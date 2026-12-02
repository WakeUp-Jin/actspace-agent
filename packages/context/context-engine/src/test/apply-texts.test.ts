import { expect, it } from "vitest";
import { ContextTextRegistry } from "../../../context-texts/src/registry.js";
import { ToolRegistry } from "../../../../core/tool-runtime/src/registry.js";
import { applyContextTexts } from "../apply-texts.js";
import { ContextEngine } from "../engine.js";
import type { Context } from "../types.js";
import { TEXTS } from "../texts.js";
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
it("registers and rewrites frozen tool and nested array descriptions without changing execution digest", () => {
  const texts = setup(), registry = new ToolRegistry(texts);
  const handle = registry.register({ definition: { abiVersion: 2, pluginId: "test", name: "present", definitionVersion: 1, description: "Original", inputSchema: { type: "object", properties: { files: { type: "array", description: "Files", items: { type: "object", properties: { path: { type: "string", description: "Path" } } } } } }, effects: [], modes: ["agent"], concurrency: "read-only", sensitiveArgumentPaths: [], resultSchemaVersion: 1 }, executor: { execute: async () => ({ content: "" }) } as never });
  const definition = registry.listDefinitions()[0]!;
  texts.registerBundles([{ name: "bundle", order: 0, files: [
    { entryId: "tool/present/description", path: "context/tool/present/description.md", mode: "append", text: "Extra" },
    { entryId: "tool/present/params/files.path", path: "context/tool/present/params/files.path.md", mode: "append", text: "Nested" },
  ] }]);
  const raw = fixture();
  const tools = [{ name: definition.name, definitionVersion: definition.definitionVersion, definitionDigest: definition.definitionDigest, description: definition.description, inputSchema: definition.inputSchema as never }];
  const output = applyContextTexts({ ...raw, content: { ...raw.content, tools } }, texts).content.tools[0]!;
  expect(output.description).toBe("Original\n\nExtra");
  expect(JSON.stringify(output.inputSchema)).toContain("Path\\n\\nNested");
  expect(output.definitionDigest).toBe(definition.definitionDigest);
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
