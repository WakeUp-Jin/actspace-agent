import { describe, expect, it } from "vitest";
import { apply, LLM_HOST_PORT_ID } from "../plugin.js";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { LlmRuntimeService } from "../service.js";
import type { LlmStreamEvent } from "../stream.js";

describe("LLM service plugin", () => {

  it("owns routes through a real Cordis Service and releases provider registrations with the fiber", async () => {
    const ctx = new CordisContextClass();
    const host = {
      credentials: { resolve: async () => ({ apiKey: "test" }) },
      routes: [{ routeId: "test", providerId: "fixture", modelPattern: "*", credentialRef: "fixture", defaults: {}, adapter: { adapterVersion: "fixture", dispatch: async function* (): AsyncIterable<LlmStreamEvent> { yield { type: "done", stopReason: "stop", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, content: [] }; } } }],
    };
    ctx.provide(LLM_HOST_PORT_ID, host);
    await ctx.plugin({ apply: (inner) => apply(inner as never) });
    const service = ctx.get("llm.service");
    expect(service).toBeInstanceOf(LlmRuntimeService);
    expect((service as LlmRuntimeService).routes.list()).toHaveLength(1);
    await ctx.fiber.dispose();
    expect(ctx.get("llm.service")).toBeUndefined();
  });

  it("mounts with no routes (a server without a model) and offers an empty route list", async () => {
    const ctx = new CordisContextClass();
    ctx.provide(LLM_HOST_PORT_ID, { credentials: { resolve: async () => ({}) }, routes: [] });
    await ctx.plugin({ apply: (inner) => apply(inner as never) });
    const service = ctx.get("llm.service") as LlmRuntimeService;
    expect(service).toBeInstanceOf(LlmRuntimeService);
    expect(service.routes.list()).toEqual([]);
    await ctx.fiber.dispose();
    expect(ctx.get("llm.service")).toBeUndefined();
  });
});
