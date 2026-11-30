import { describe, expect, it } from "vitest";
import { findToolDrift, readToolDefinitions, toolDriftNote } from "../tool-drift.js";

const file = (text: string) => [{ path: "plugin.ts", text }];

const TEMPLATE_LIKE = (description: string, extra = "") => `
import { definePlugin, defineTool, registerTool } from "@actspace/plugin-sdk";
const PLUGIN_ID = "custom.demo";
const wordCount = defineTool({
  pluginId: PLUGIN_ID,
  name: "word_count",
  description: ${JSON.stringify(description)},
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
  permission: "allow",
  ${extra}
  execute: (args) => String(args.text),
});
export const apply = definePlugin((ctx) => { registerTool(ctx, wordCount); });
`;

describe("readToolDefinitions", () => {
  it("reads a defineTool with literal fields and a top-level const pluginId", () => {
    const [tool] = readToolDefinitions(file(TEMPLATE_LIKE("统计字数")));
    expect(tool).toMatchObject({ name: "word_count", pluginId: "custom.demo", definitionVersion: 1, modes: ["agent"], concurrency: "exclusive", effects: [] });
  });

  it("reads registerTool(ctx, {...}) and understands as const, template literals and string concatenation", () => {
    const tools = readToolDefinitions(file(`
      const base = "说明";
      registerTool(ctx, { pluginId: "custom.demo", name: "a_tool", description: \`\${base}一\`, inputSchema: { type: "object" } as const, modes: ["agent", "plan"] as const, definitionVersion: 2, execute: () => "" });
      registerTool(ctx, { pluginId: "custom.demo", name: "b_tool", description: base + "二", inputSchema: { type: "object" }, execute: () => "" });
    `));
    expect(tools.map((tool) => [tool.name, tool.description, tool.definitionVersion])).toEqual([["a_tool", "说明一", 2], ["b_tool", "说明二", 1]]);
  });

  it("skips what it cannot read without running code: computed fields, spreads, imported values, calls", () => {
    expect(readToolDefinitions(file(`defineTool({ pluginId: "custom.demo", name: "x", description: describe(), inputSchema: {}, execute: () => "" });`))).toEqual([]);
    expect(readToolDefinitions(file(`defineTool({ ...base, name: "x", execute: () => "" });`))).toEqual([]);
    expect(readToolDefinitions(file(`import { DESCRIPTION } from "./text.js"; defineTool({ pluginId: "custom.demo", name: "x", description: DESCRIPTION, inputSchema: {}, execute: () => "" });`))).toEqual([]);
    expect(readToolDefinitions(file(`defineTool({ pluginId: "custom.demo", name: "bad name", description: "d", inputSchema: {}, execute: () => "" });`))).toEqual([]);
  });
});

describe("findToolDrift", () => {
  const digestOf = (description: string, extra = "") => {
    const [tool] = readToolDefinitions(file(TEMPLATE_LIKE(description, extra)));
    return new Map([[`${tool!.name}@${tool!.definitionVersion}`, tool!.definitionDigest]]);
  };

  it("reports a definition that differs from the registry's digest under the same name@definitionVersion", () => {
    expect(findToolDrift(file(TEMPLATE_LIKE("新说明")), digestOf("旧说明"))).toEqual([{ name: "word_count", definitionVersion: 1 }]);
    expect(findToolDrift(file(TEMPLATE_LIKE("说明", `effects: [{ capabilityId: "process", mode: "execute", resourceScope: "workspace" }],`)), digestOf("说明"))).toHaveLength(1);
  });

  it("reports nothing for the same definition, a changed body, a raised definitionVersion, or a tool the registry never saw", () => {
    expect(findToolDrift(file(TEMPLATE_LIKE("说明")), digestOf("说明"))).toEqual([]);
    expect(findToolDrift(file(TEMPLATE_LIKE("说明").replace("String(args.text)", "String(args.text) + '!'")), digestOf("说明"))).toEqual([]);
    expect(findToolDrift(file(TEMPLATE_LIKE("新说明", "definitionVersion: 2,")), digestOf("旧说明"))).toEqual([]);
    expect(findToolDrift(file(TEMPLATE_LIKE("新说明")), new Map())).toEqual([]);
  });
});

describe("toolDriftNote", () => {
  it("names the tools and the way out", () => {
    const note = toolDriftNote([{ name: "a_tool", definitionVersion: 1 }, { name: "b_tool", definitionVersion: 3 }]);
    expect(note).toContain("a_tool、b_tool");
    expect(note).toContain("definitionVersion 没升");
    expect(note).toContain("definitionVersion 加 1");
  });
});
