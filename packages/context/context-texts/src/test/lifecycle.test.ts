import { expect, it } from "vitest";
import { CordisContextClass, getService } from "@actspace/cordis-adapter";
import { apply } from "../plugin.js";
import { manifest } from "../manifest.js";
import { CONTEXT_TEXTS_SERVICE } from "../types.js";

it("publishes the declared global service and releases it with its Cordis owner", async () => {
  const ctx = new CordisContextClass();
  expect(manifest.behaviors[0]!.provides).toContain(CONTEXT_TEXTS_SERVICE.id);
  await ctx.plugin({ apply: inner => apply(inner as never) });
  const texts = getService(ctx, CONTEXT_TEXTS_SERVICE)!;
  expect(texts.list()).toEqual([]);
  texts.register({ id: "message/lifecycle", text: "default", variables: [], resident: false, owner: { kind: "builtin", pluginId: "test" } });
  expect(texts.get("message/lifecycle")).toBe("default");
  await ctx.fiber.dispose();
  expect(getService(ctx, CONTEXT_TEXTS_SERVICE)).toBeUndefined();
});
