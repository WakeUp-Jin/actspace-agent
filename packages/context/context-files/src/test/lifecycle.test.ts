import { ContextTextRegistry } from "@actspace/context-texts";
import { expect, it } from "vitest";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { apply } from "../plugin.js";
import { manifest } from "../manifest.js";
import { DEFAULT_CONTEXT_FILES_CONFIG } from "../index.js";

it.each([undefined, {}])("loads empty context-files and preserves the shared registry service (%j)", async config => {
  const ctx = new CordisContextClass();
  const texts = new ContextTextRegistry();
  ctx.provide("actspace.host.session", { dataRoot: "/unused" });
  ctx.provide("context.texts", texts);
  expect(manifest.behaviors[0]!.injects).toEqual(["context.texts", "actspace.host.session"]);
  expect(manifest.behaviors[0]!.config).toEqual(DEFAULT_CONTEXT_FILES_CONFIG);
  expect(manifest.behaviors[0]!.provides).toEqual([]);
  const plugin = await ctx.plugin({ apply: inner => apply(inner as never, config) });
  expect(ctx.get("context.texts")).toBe(texts);
  await plugin.dispose();
  expect(ctx.get("context.texts")).toBe(texts);
  await ctx.fiber.dispose();
});
