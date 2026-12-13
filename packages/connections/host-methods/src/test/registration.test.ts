import { expect, it, vi } from "vitest";
import { HostError } from "@actspace/shared/host-protocol";
import { bindModelRoute, install, check, spaceCall, type Registry } from "../index.js";

it("keeps the remote model route on its own Host through unload and re-registration", () => {
  const a: Registry = { add: vi.fn(), publish: vi.fn() };
  const b: Registry = { add: vi.fn(), publish: vi.fn() };
  const first = vi.fn(), second = vi.fn();
  const stop = bindModelRoute(a, first);
  expect(a.modelRoute).toBe(first);
  expect(b.modelRoute).toBeUndefined();
  expect(() => bindModelRoute(a, second)).toThrow("Duplicate model route");
  stop();
  const remove = bindModelRoute(a, second);
  stop();
  expect(a.modelRoute).toBe(second);
  remove();
  expect(a.modelRoute).toBeUndefined();
});
it("checks named fields and unwinds partial plugin registration in reverse order", () => {
  const removed: string[] = [];
  const registry = {
    add: vi.fn((name: string) => {
      if (name === "hosts.modelSources") throw new Error("duplicate");
      return () => removed.push(name);
    }),
    publish: vi.fn(),
  };
  expect(() =>
    install(registry, (on) => {
      on("hosts.list", {}, () => []);
      on("hosts.handList", {}, () => []);
      on("hosts.modelSources", {}, () => {
        throw new Error("unexpected dispatch");
      });
    }),
  ).toThrow(/duplicate/);
  expect(removed).toEqual(["hosts.handList", "hosts.list"]);
  expect(check({ root: "ok", path: "extra" }, { root: "s" })).toBe(false);
  expect(check({ root: "ok" }, { root: "s", "enabled?": "b" })).toBe(true);
});

it("waits for the actual settings write and aborts rejected bundle changes without publishing", async () => {
  const { DEFAULT_HARNESS_EVOLUTION_SETTINGS } = await import("@actspace/shared");
  const handlers = new Map<string, Parameters<Registry["add"]>[2]>();
  const order: string[] = [];
  const registry: Registry = {
    add(method, _version, handler) {
      handlers.set(method, handler);
      return () => handlers.delete(method);
    },
    publish: vi.fn(),
    async commitDomain(expected, write) {
      order.push(expected);
      const result = await write();
      order.push("published");
      return result;
    },
  };
  let fail = true;
  const dispose = install(registry, on => {
    on("harnessEvolution.setSettings", {}, async () => {
      await Promise.resolve();
      order.push("write");
      if (fail) throw Error("save failed");
      return DEFAULT_HARNESS_EVOLUTION_SETTINGS;
    });
    on("plugins.setBundleEnabled", { bundle: "s", enabled: "b" }, () => ({
      application: "load-failed", failures: [{ message: "failed" }], nextStep: "",
    }));
  });
  const caller = { connectionId: "c", deviceId: "d", afterReply: vi.fn(), onClose: vi.fn() };
  const save = () => handlers.get("harnessEvolution.setSettings")!({ expectedRevision: "rev" }, caller);
  await expect(save()).rejects.toThrow("save failed");
  expect(order).toEqual(["rev", "write"]);
  await expect(handlers.get("plugins.setBundleEnabled")!({
    expectedRevision: "rev", bundle: "demo", enabled: true,
  }, caller)).resolves.toMatchObject({ application: "load-failed" });
  expect(order).toEqual(["rev", "write", "rev"]);
  fail = false;
  expect(await save()).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
  expect(order.slice(-3)).toEqual(["rev", "write", "published"]);
  dispose();
});

it.each(["SERVER_TOO_OLD", "SERVER_IS_HAND", "SERVER_READONLY", "BUILTIN_READONLY"])("preserves %s across the Space port", async code => {
  expect(await spaceCall(() => { throw Object.assign(new Error("拒绝"), { code }); }))
    .toEqual({ ok: false, code, message: "拒绝" });
});

it.each([
  [new HostError("CONFLICT", "Call conflict"), "CONFLICT"],
  [new HostError("MAINTENANCE", "Peer disconnected", true), "UNAVAILABLE"],
  [Object.assign(new Error("closed"), { name: "HostDisconnectedError" }), "UNAVAILABLE"],
] as const)("maps peer errors to Space failures", async (error, code) => {
  expect(await spaceCall(() => { throw error; })).toEqual({ ok: false, code, message: error.message });
});
