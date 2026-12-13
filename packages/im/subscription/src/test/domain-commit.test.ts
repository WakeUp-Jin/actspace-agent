import type { Registry } from "@actspace/host-methods";
import { expect, it, vi } from "vitest";
import { registerSubscriptionMethods } from "../host-methods.js";
import { fakeSource, FEISHU_LIKE, fixture } from "./helpers.js";

it("serializes channel writes, rolls back an unpublished change and refuses a competing stale revision", async () => {
  const f = await fixture();
  const handlers = new Map<string, Parameters<Registry["add"]>[2]>();
  let revision = 0;
  let fail = false;
  let active = false;
  const committed: (() => void)[] = [], aborted: (() => void)[] = [];
  f.secrets.afterCommit = fn => active ? committed.push(fn) : fn();
  f.secrets.onAbort = fn => aborted.push(fn);
  const registry: Registry = {
    add(method, _version, handler) {
      handlers.set(method, handler);
      return () => handlers.delete(method);
    },
    publish: vi.fn(),
    async commitDomain(expected, write) {
      if (expected !== String(revision)) throw Error("conflict");
      const values = new Map(f.secretValues);
      active = true;
      try {
        const result = await write();
        if (fail) throw Error("disk");
        revision++;
        for (const commit of committed) commit();
        return result;
      } catch (error) {
        f.secretValues.clear();
        for (const [key, value] of values) f.secretValues.set(key, value);
        for (const abort of aborted.reverse()) abort();
        throw error;
      } finally {
        active = false;
        committed.length = aborted.length = 0;
      }
    },
  };
  const dispose = registerSubscriptionMethods(registry, f.service);
  const caller = { deviceId: "device", connectionId: "connection", onClose: vi.fn(), afterReply: vi.fn() };
  const save = (appId: string, id?: string) => handlers.get("subscriptions.saveChannel")!({
    expectedRevision: String(revision), kind: "example", config: { appId }, spaceId: "spc_one", secret: "fixture", id,
  }, caller);
  try {
    const source = fakeSource("example", FEISHU_LIKE.schema, FEISHU_LIKE.extras);
    f.service.registerSource(source.registration);
    await expect(save("")).resolves.toMatchObject({ ok: false });
    expect(revision).toBe(0);
    await expect(save("initial")).resolves.toMatchObject({ ok: true });
    const id = (await f.service.listChannels())[0]!.id;
    const runs = source.start.mock.calls.length;
    fail = true;
    await expect(save("failed", id)).rejects.toThrow("disk");
    expect(revision).toBe(1);
    expect((await f.service.listChannels())[0]?.config.appId).toBe("initial");
    expect(source.start).toHaveBeenCalledTimes(runs);
    fail = false;
    const [one, two] = await Promise.allSettled([save("winner", id), save("late", id)]);
    expect(one).toMatchObject({ status: "fulfilled", value: { ok: true } });
    expect(two).toMatchObject({ status: "rejected", reason: Error("conflict") });
    expect(revision).toBe(2);
    expect((await f.service.listChannels())[0]?.config.appId).toBe("winner");
  } finally {
    dispose();
    await f.cleanup();
  }
});
