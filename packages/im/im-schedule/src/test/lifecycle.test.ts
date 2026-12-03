import { SUBSCRIPTION_SERVICE_ID } from "@actspace/shared";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { apply, inject } from "../plugin.js";
import { IM_SCHEDULE_SERVICE, IM_SCHEDULE_SERVICE_ID } from "../service-keys.js";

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

describe("im-schedule", () => {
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
    expect(manifest.behaviors[0]?.provides).toEqual([IM_SCHEDULE_SERVICE_ID]);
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
    const one = first.provided.get(IM_SCHEDULE_SERVICE.id);
    const two = second.provided.get(IM_SCHEDULE_SERVICE.id);
    expect(one).toMatchObject({ kind: "schedule", registered: true });
    expect(one).not.toBe(two);
    expect(registrations).toHaveLength(2);
  });
});
