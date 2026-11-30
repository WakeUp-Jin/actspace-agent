import { afterEach, describe, expect, it } from "vitest";
import { cleanup, harness } from "./fixtures.js";

afterEach(cleanup);

describe("applySwap", () => {
  it("makes the new generation current for new leases while an old lease keeps the old one", async () => {
    const h = await harness();
    const control = await h.start({ level: "builtin" });
    const old = await control.acquire("main");
    const a = await h.bundle("a");
    const result = await control.applySwap(h.selection([a]), { edit: "add-a" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.authorization).toEqual({ actor: "Host", decisionId: "plugin-edit:add-a" });
    const fresh = await control.acquire("main");
    expect(fresh.generationId).not.toBe(old.generationId);
    expect(fresh.getService<{ read(): string }>("svc.a")?.read()).toBe("custom.a");
    expect(old.getService("svc.a")).toBeUndefined();
    expect(old.getService<{ read(): string }>("reader")?.read()).toBe("base");
    await old.release();
    await fresh.release();
  });

  it("keeps main unchanged and names the plugin when the new composition fails to mount", async () => {
    const h = await harness();
    const control = await h.start({ level: "builtin" });
    const before = control.inspect().current!;
    const broken = await h.bundle("broken", true);
    const result = await control.applySwap(h.selection([broken]), { edit: "broken" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toMatchObject({ stage: "apply-swap", pluginId: "custom.broken", message: expect.stringContaining("custom.broken apply failed"), stack: expect.any(String) });
    expect(control.inspect().current).toEqual(before);
    expect(await h.services(control, ["svc.broken", "reader"])).toEqual({ "svc.broken": undefined, reader: "base" });
  });
});

describe("applyInPlace", () => {
  it("adds a plugin to the current generation: a lease already held sees it, the generation id stays", async () => {
    const h = await harness();
    const control = await h.start({ level: "builtin" });
    const held = await control.acquire("main");
    const before = control.inspect().current!;
    const a = await h.bundle("a");
    const result = await control.applyInPlace(h.selection([a]), { edit: "add-a" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record).toMatchObject({ revision: before.revision + 1, previousRevision: before.revision, authorization: { decisionId: "plugin-edit:add-a" } });
    expect(held.getService<{ read(): string }>("svc.a")?.read()).toBe("custom.a");
    expect(held.getService<{ read(): string }>("reader")?.read()).toBe("base");
    const fresh = await control.acquire("main");
    expect(fresh.generationId).toBe(held.generationId);
    expect(fresh.revision).toBe(before.revision + 1);
    await fresh.release();

    const removed = await control.applyInPlace(h.selection([]), { edit: "remove-a" });
    expect(removed.ok).toBe(true);
    expect(held.getService("svc.a")).toBeUndefined();
    await held.release();
  });

  it("leaves the generation as it was and names the plugin when the new entry fails to start", async () => {
    const h = await harness();
    const control = await h.start({ level: "builtin" });
    const held = await control.acquire("main");
    const before = control.inspect().current!;
    const broken = await h.bundle("broken", true);
    const result = await control.applyInPlace(h.selection([broken]), { edit: "broken" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toMatchObject({ stage: "apply-in-place", pluginId: "custom.broken", message: expect.stringContaining("custom.broken apply failed") });
    expect(control.inspect().current).toEqual(before);
    expect(held.getService("svc.broken")).toBeUndefined();
    expect(held.getService<{ read(): string }>("reader")?.read()).toBe("base");
    const fresh = await control.acquire("main");
    expect(fresh.revision).toBe(before.revision);
    await fresh.release();
    await held.release();
  });

  it("a later restart with the same selection restores the in-place revision", async () => {
    const h = await harness();
    const first = await h.start({ level: "builtin" });
    const a = await h.bundle("a");
    const result = await first.applyInPlace(h.selection([a]), { edit: "add-a" });
    if (!result.ok) throw new Error(result.failure.message);
    await first.close();
    const again = await h.start({ level: "approved", selection: h.selection([a]) });
    expect(again.inspect().current!.revision).toBe(result.record.revision);
    expect(await h.services(again, ["svc.a"])).toEqual({ "svc.a": "custom.a" });
  });
});
