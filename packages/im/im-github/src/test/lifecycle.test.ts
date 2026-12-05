import { SUBSCRIPTION_SERVICE_ID } from "@actspace/shared";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { apply, inject } from "../plugin.js";
import { IM_GITHUB_SERVICE, IM_GITHUB_SERVICE_ID } from "../service-keys.js";
import { configSchema } from "../service.js";

function fakeContext(services: Record<string, unknown>) {
  const provided = new Map<string, unknown>();
  const ctx = {
    get: (id: string) => provided.get(id) ?? services[id],
    provide: (id: string, value: unknown) => {
      provided.set(id, value);
    },
  };
  return { ctx: ctx as never, provided };
}

describe("im-github", () => {
  it("unregisters its source on disposal", () => {
    let disposed: (() => void) | undefined;
    let removed = false;
    const fake = fakeContext({
      [SUBSCRIPTION_SERVICE_ID]: {
        registerSource: () => () => {
          removed = true;
        },
      },
    });
    Object.assign(fake.ctx as object, {
      effect: (setup: () => () => void) => {
        disposed = setup();
      },
    });
    apply(fake.ctx);
    expect(removed).toBe(false);
    disposed?.();
    expect(removed).toBe(true);
  });

  it("declares the services it needs and provides", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([IM_GITHUB_SERVICE_ID]);
    expect(SUBSCRIPTION_SERVICE.id).toBe(SUBSCRIPTION_SERVICE_ID);
  });

  it("fails at load time when the subscription service is missing", () => {
    expect(() => apply(fakeContext({}).ctx)).toThrow("requires im.subscription");
  });

  it("two copies installed side by side do not share state", () => {
    const registrations: unknown[] = [];
    const subscription = {
      registerSource: (registration: unknown) => {
        registrations.push(registration);
        return () => {};
      },
    };
    const first = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    const second = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    apply(first.ctx);
    apply(second.ctx);
    const one = first.provided.get(IM_GITHUB_SERVICE.id);
    const two = second.provided.get(IM_GITHUB_SERVICE.id);
    expect(one).toMatchObject({ kind: "github", registered: true });
    expect(one).not.toBe(two);
    expect(registrations).toHaveLength(2);
  });

  it("registers as a channel named after the login and routed by repository", () => {
    const registrations: { definition: Record<string, unknown> }[] = [];
    const fake = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: { registerSource: (value: { definition: Record<string, unknown> }) => { registrations.push(value); return () => {}; } } });
    Object.assign(fake.ctx as object, { effect: (setup: () => () => void) => { setup(); } });
    apply(fake.ctx);
    expect(registrations[0]!.definition.channel).toEqual({ nameFrom: "login", route: { label: "仓库", field: "repositories", targets: "field" } });
  });

  it("keeps the repositories outside and moves the other filter fields into advanced settings", () => {
    expect(configSchema.filter.filter(field => !field.advanced).map(field => field.key)).toEqual(["repositories"]);
    expect(configSchema.filter.filter(field => field.advanced).map(field => field.key)).toEqual(["events", "mentionsOnly", "senders", "pollSeconds"]);
    expect(configSchema.account.every(field => !field.advanced)).toBe(true);
  });
});
