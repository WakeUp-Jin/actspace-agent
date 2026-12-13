import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SPACE_SERVICE } from "@actspace/space";
import { CONTEXT_TEXTS_SERVICE_ID } from "@actspace/shared";
import { apply, inject } from "../plugin.js";
import { manifest } from "../manifest.js";
import { SUBSCRIPTION_HOST_PORT, SUBSCRIPTION_SERVICE } from "../service-keys.js";
import type { Subscriptions } from "../service.js";
import { fakeSource } from "./helpers.js";

/** A registry stand-in: what a plugin registers is what it can read back. */
function fakeTexts() {
  const entries = new Map<string, { text: string }>();
  return {
    register: (entry: { id: string; text: string }) => { entries.set(entry.id, entry); return () => entries.delete(entry.id); },
    get: (id: string, variables: Record<string, unknown> = {}) =>
      (entries.get(id)?.text ?? "").replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(variables[key])),
  };
}
function fakeContext(services: Record<string, unknown> = {}) {
  const provided = new Map<string, unknown>();
  const disposers: (() => unknown)[] = [];
  const ctx = {
    get: (id: string) => provided.get(id) ?? services[id],
    provide: (id: string, value: unknown) => { provided.set(id, value); },
    effect: (effect: () => (() => unknown)) => { disposers.push(effect()); },
  };
  return { ctx: ctx as never, provided, dispose: () => Promise.all(disposers.map(dispose => dispose())) };
}

describe("subscription plugin", () => {
  it("keeps the plugin inject list and the manifest in step", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([SUBSCRIPTION_SERVICE.id]);
  });
  it("fails at load time when the Space or credential Host port is missing", async () => {
    await expect(apply(fakeContext().ctx)).rejects.toThrow("requires space.service");
    await expect(apply(fakeContext({ [SPACE_SERVICE.id]: {}, [CONTEXT_TEXTS_SERVICE_ID]: fakeTexts() }).ctx)).rejects.toThrow("requires actspace.host.subscription");
  });
  it("two installed plugin copies isolate registrations, observers, cursors and lifecycle", async () => {
    const root = await mkdtemp(join(tmpdir(), "subscription-lifecycle-"));
    const host = (directory: string) => ({ dataRoot: join(root, directory), secrets: { transact: <T>(write: () => Promise<T>) => write(), readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: (fn: () => void) => fn(), onAbort: () => {}, get: async () => undefined, set: async () => {}, delete: async () => {} } });
    const one = fakeContext({ [SPACE_SERVICE.id]: {}, [CONTEXT_TEXTS_SERVICE_ID]: fakeTexts(), [SUBSCRIPTION_HOST_PORT.id]: host("one") });
    const two = fakeContext({ [SPACE_SERVICE.id]: {}, [CONTEXT_TEXTS_SERVICE_ID]: fakeTexts(), [SUBSCRIPTION_HOST_PORT.id]: host("two") });
    try {
      await apply(one.ctx); await apply(two.ctx);
      const first = one.provided.get(SUBSCRIPTION_SERVICE.id) as Subscriptions;
      const second = two.provided.get(SUBSCRIPTION_SERVICE.id) as Subscriptions;
      expect(first).not.toBe(second);
      const sourceOne = fakeSource(); const sourceTwo = fakeSource();
      first.registerSource(sourceOne.registration); second.registerSource(sourceTwo.registration);
      await first.create("spc_one", { source: "fake", name: "One" });
      await second.create("spc_two", { source: "fake", name: "Two" });
      await sourceOne.host.state.set("cursor", 1);
      expect(await sourceTwo.host.state.get("cursor")).toBeUndefined();
      await one.dispose();
      expect(sourceOne.signals[0]!.aborted).toBe(true);
      expect(sourceTwo.signals[0]!.aborted).toBe(false);
      expect(second.sources()).toHaveLength(1);
    } finally { await one.dispose(); await two.dispose(); await rm(root, { recursive: true, force: true }); }
  });
});
