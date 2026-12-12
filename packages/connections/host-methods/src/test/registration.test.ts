import { expect, it, vi } from "vitest";
import { bindModelRoute, install, check, type Registry } from "../index.js";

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
      if (name === "hosts.call") throw new Error("duplicate");
      return () => removed.push(name);
    }),
    publish: vi.fn(),
  };
  expect(() =>
    install(registry, (on) => {
      on("hosts.list", {}, () => []);
      on("hosts.handList", {}, () => []);
      on("hosts.call", {}, () => {
        throw new Error("unexpected dispatch");
      });
    }),
  ).toThrow(/duplicate/);
  expect(removed).toEqual(["hosts.handList", "hosts.list"]);
  expect(check({ root: "ok", path: "extra" }, { root: "s" })).toBe(false);
  expect(check({ root: "ok" }, { root: "s", "enabled?": "b" })).toBe(true);
});
