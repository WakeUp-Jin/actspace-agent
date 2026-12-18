import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { EVALUATION_CREDENTIALS_HOST_PORT_ID, HARNESS_EVALUATION_SERVICE_ID, MODEL_CONNECTION_HOST_PORT_ID } from "../types.js";

describe("Harness 评估插件", () => {
  it("声明评估服务、现有数据目录端口和可选模型连接", () => {
    expect(manifest.behaviors[0]?.provides).toContain(HARNESS_EVALUATION_SERVICE_ID);
    expect(manifest.behaviors[0]?.injects).toContain("actspace.host.session");
    expect(manifest.behaviors[0]?.optionalInjects).toContain(MODEL_CONNECTION_HOST_PORT_ID);
    expect(manifest.behaviors[0]?.optionalInjects).toContain(EVALUATION_CREDENTIALS_HOST_PORT_ID);
    expect(manifest.behaviors[0]?.optionalInjects).toContain("space.roster");
  });
});

it("Host 插件注册判定草稿、使用同一份注入声明，卸载时注销", async () => {
  const { ContextTextRegistry } = await import("@actspace/context-texts");
  const { CordisContextClass } = await import("@actspace/cordis-adapter");
  const { apply, inject } = await import("../plugin.js");
  const ctx = new CordisContextClass(); const texts = new ContextTextRegistry();
  ctx.provide("actspace.host.session", { dataRoot: "/unused" });
  ctx.provide("context.texts", texts); ctx.provide("llm.service", {});
  expect(inject).toEqual(manifest.behaviors[0]!.injects);
  expect(manifest.behaviors[0]!.optionalInjects).toContain("session.storage");
  const plugin = await ctx.plugin({ apply: inner => apply(inner as never) });
  expect(texts.get("prompt/replay-judge", { reason: "problem", task: "task", trace_a: "A", trace_b: "B" })).toContain("problem");
  expect(ctx.get("harness.evaluation")).toBeDefined();
  // Host 没有提供登录信息端口时服务照常加载，连接返回不可用。
  expect(await (ctx.get("harness.evaluation") as { connectProvider(input: unknown): Promise<unknown> }).connectProvider({ provider: "modal", tokenId: "a", tokenSecret: "b" }))
    .toMatchObject({ ok: false, reason: "unavailable" });
  await plugin.dispose();
  expect(() => texts.get("prompt/replay-judge")).toThrow();
  await ctx.fiber.dispose();
});
