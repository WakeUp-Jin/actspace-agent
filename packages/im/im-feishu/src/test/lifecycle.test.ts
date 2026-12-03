import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_SERVICE_ID } from "@actspace/shared";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { apply, inject } from "../plugin.js";
import { manifest } from "../manifest.js";
import { IM_FEISHU_SERVICE, IM_FEISHU_SERVICE_ID } from "../service-keys.js";

function fakeContext(services: Record<string, unknown>) {
  const provided = new Map<string, unknown>();
  const effects: (() => void)[] = [];
  const ctx = { effect: (fn: () => unknown) => { const cleanup = fn(); if (typeof cleanup === "function") effects.push(cleanup as () => void); }, get: (id: string) => provided.get(id) ?? services[id], provide: (id: string, value: unknown) => { provided.set(id, value); } };
  return { ctx: ctx as never, provided, dispose: () => effects.forEach(cleanup => { cleanup(); }) };
}

describe("im-feishu", () => {
  it("declares the services it needs and provides", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([IM_FEISHU_SERVICE_ID]);
    expect(SUBSCRIPTION_SERVICE.id).toBe(SUBSCRIPTION_SERVICE_ID);
  });

  it("fails at load time when the subscription service is missing", () => {
    expect(() => apply(fakeContext({}).ctx)).toThrow("requires im.subscription");
  });

  it("unregisters its source when the plugin is disposed", () => {
    let disposed = false;
    const subscription = { registerSource: () => () => { disposed = true; } };
    const context = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    apply(context.ctx);
    expect(disposed).toBe(false);
    context.dispose();
    expect(disposed).toBe(true);
  });

  it("two copies installed side by side do not share state", () => {
    const registrations: unknown[] = [];
    const subscription = { registerSource: (value: unknown) => { registrations.push(value); return () => {}; } };
    const first = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    const second = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    apply(first.ctx);
    apply(second.ctx);
    const one = first.provided.get(IM_FEISHU_SERVICE.id);
    const two = second.provided.get(IM_FEISHU_SERVICE.id);
    expect(one).toMatchObject({ kind: "feishu", registered: true });
    expect(one).not.toBe(two);
    expect(registrations).toHaveLength(2);
  });
});
