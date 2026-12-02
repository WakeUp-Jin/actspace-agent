import { ContextTextRegistry } from "../../../context-texts/src/registry.js";
import { describe, expect, it } from "vitest";
import { apply, PROMPT_HOST_PORT_ID } from "../plugin.js";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { SystemPromptService } from "../plugin.js";

describe("prompt plugin lifecycle", () => {

  it("owns prompt source cache through a Cordis Service", async () => {
    const ctx = new CordisContextClass();
    ctx.provide("context.texts", new ContextTextRegistry());
    ctx.provide(PROMPT_HOST_PORT_ID, { workspaceRoot: "/workspace" });
    await ctx.plugin({ inject: [PROMPT_HOST_PORT_ID], apply: (inner) => apply(inner as never) });
    expect(ctx.get("prompt.runtime")).toBeInstanceOf(SystemPromptService);
    await ctx.fiber.dispose();
    expect(ctx.get("prompt.runtime")).toBeUndefined();
  });
});

it("registers global defaults in the background without reading a workspace and diagnoses read failures", async () => {
  const { vi } = await import("vitest");
  const { SkillCatalog } = await import("@actspace/skill");
  const texts = new ContextTextRegistry(), resolveSource = vi.fn();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const ctx = new CordisContextClass();
  ctx.provide("context.texts", texts);
  ctx.provide(PROMPT_HOST_PORT_ID, { workspaceRoot: "/must-not-read", resolveSource, resolveUserSource: () => ({ instructions: [], skills: new SkillCatalog(), warnings: [], loadGlobalSkills: async () => { await waiting; return new SkillCatalog([{ id: "global", name: "global", description: "Global", path: "/global/SKILL.md", source: "actspace-home", contentDigest: "body", fileText: "global file" }]); } }) });
  await ctx.plugin({ apply: inner => apply(inner as never) });
  expect(resolveSource).not.toHaveBeenCalled();
  expect(texts.entry("skills/global")).toBeUndefined();
  release();
  await vi.waitFor(() => expect(texts.entry("skills/global")).toBeDefined());
  await ctx.fiber.dispose();
  expect(texts.entry("skills/global")).toBeUndefined();
  const failing = new CordisContextClass();
  failing.provide("context.texts", texts);
  failing.provide(PROMPT_HOST_PORT_ID, { workspaceRoot: "/", resolveUserSource: () => ({ instructions: [], skills: new SkillCatalog(), warnings: [], loadGlobalSkills: async () => { throw new Error("unreadable global source"); } }) });
  const exported: string[] = [];
  const remove = failing.logger.exporter({ export(message) { exported.push(message.args.map(String).join(" ")); } });
  await failing.plugin({ apply: inner => apply(inner as never) });
  await vi.waitFor(() => expect(exported.join("\n")).toContain("Global context text registration failed"));
  remove();
  await failing.fiber.dispose();
});
