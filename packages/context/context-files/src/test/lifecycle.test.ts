import { expect, it } from "vitest";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { apply } from "../plugin.js";
import { manifest } from "../manifest.js";
import { DEFAULT_CONTEXT_FILES_CONFIG } from "../index.js";

it("loads the context-files scaffold with empty config without modifying the shared registry", async () => {
  const ctx = new CordisContextClass();
  const texts = Object.freeze({ marker: "shared Host service" });
  ctx.provide("context.texts", texts);
  expect(manifest.behaviors[0]!.injects).toEqual(["context.texts"]);
  expect(manifest.behaviors[0]!.config).toEqual(DEFAULT_CONTEXT_FILES_CONFIG);
  expect(manifest.behaviors[0]!.provides).toEqual([]);
  const plugin = await ctx.plugin({ apply: inner => apply(inner as never) });
  expect(ctx.get("context.texts")).toBe(texts);
  await plugin.dispose();
  expect(ctx.get("context.texts")).toBe(texts);
  await ctx.fiber.dispose();
});
