import { describe, expect, it } from "vitest";
import { ToolRuntime } from "@actspace/tool-runtime";
import { apply, registerTools, TOOL_DEFINITIONS } from "../plugin.js";
import { manifest } from "../manifest.js";

describe("web-tools lifecycle", () => {
  it("publishes an Anthropic-compatible object schema for the Chat web tool", () => {
    const schema = TOOL_DEFINITIONS.find(item => item.localName === "web")!.definition.inputSchema;
    expect(schema).toMatchObject({ type: "object", required: ["action"], properties: { action: { enum: ["search", "open"] }, query: { type: "string" }, url: { type: "string" } } });
    for (const keyword of ["oneOf", "allOf", "anyOf"]) expect(schema).not.toHaveProperty(keyword);
  });
  it("owns its manifest, registers exactly its tools, rejects duplicates and disposes", async () => {
    const runtime = new ToolRuntime();
    const registrations = registerTools(runtime, {});
    expect(runtime.registry.listDefinitions().map(item => item.pluginId)).toEqual(TOOL_DEFINITIONS.map(() => manifest.pluginId));
    expect(() => registerTools(runtime, {})).toThrow();
    for (const item of registrations) await item.handle.dispose();
    for (const item of TOOL_DEFINITIONS) expect(() => runtime.registry.capture(item.localName)).toThrow(/not active/);
  });
  it("rejects a missing Host port before registering", async () => {
    const runtime = new ToolRuntime();
    await expect(apply({ get: (id: string) => id === "tools.runtime" ? runtime : undefined } as never)).rejects.toThrow(/requires/);
    expect(runtime.registry.listDefinitions()).toEqual([]);
  });
  it("leaves out a tool the Host port says is unavailable, and registers the rest", async () => {
    const runtime = new ToolRuntime();
    const registrations = registerTools(runtime, {}, tool => tool !== "web_search");
    expect(registrations.map(item => item.localName)).toEqual(["web", "web_fetch"]);
    expect(() => runtime.registry.capture("web_search")).toThrow(/not active/);
    for (const item of registrations) await item.handle.dispose();
  });
  it("rechecks a mounted search handler before listing or executing it", async () => {
    const runtime = new ToolRuntime();
    let enabled = false;
    let calls = 0;
    const registrations = registerTools(runtime, {
      web_search: async () => { calls++; return { status: "completed", modelOutput: [], summary: "ok" }; },
    }, name => name !== "web_search" || enabled);
    try {
      const names = () => runtime.registry.listDefinitions().map(item => item.name);
      expect(names()).not.toContain("web_search");
      enabled = true;
      expect(names()).toContain("web_search");
      const { executor } = runtime.registry.capture("web_search");
      await executor.execute({ query: "sample" }, {} as never);
      enabled = false;
      expect(names()).not.toContain("web_search");
      expect(await executor.execute({ query: "sample" }, {} as never)).toMatchObject({ status: "failed" });
      expect(calls).toBe(1);
    } finally {
      for (const item of registrations) await item.handle.dispose();
    }
  });
});
