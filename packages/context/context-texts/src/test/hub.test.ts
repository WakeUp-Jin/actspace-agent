import { describe, expect, it, vi } from "vitest";
import { CordisContextClass, getService, provideService } from "@actspace/cordis-adapter";
import { BASE_HARNESS_ID, ContextTextHub, createContextTextsHostPort } from "../hub.js";
import { apply } from "../plugin.js";
import { validate } from "../validate.js";
import { CONTEXT_TEXTS_HOST_PORT, CONTEXT_TEXTS_SERVICE, type ContextTextBundle, type ContextTextRegistration } from "../types.js";

const owner = { kind: "builtin", pluginId: "test" } as const;
const registration = (id: string, text: string): ContextTextRegistration => ({ id, text, variables: [], resident: true, owner });
const bundle = (text: string): ContextTextBundle => ({ name: "test", order: 0, files: [{ entryId: "system/test", path: "context/system/test.md", mode: "append", text }] });

describe("context text hub", () => {
  it("takes a read-only Harness view with the same defaults, provenance, warnings and resident usage as its live table", () => {
    const port = createContextTextsHostPort();
    const host = port.host(), main = port.harness("main"), worker = port.harness("agt_worker");
    host.register(registration("message/notice", "host notice"));
    main.register(registration("system/test", "main default"));
    worker.register(registration("system/test", "worker default"));
    worker.registerBundles([bundle("worker rule")], { residentLimit: 100, warnings: [{ code: "invalid-file", message: "fixture warning" }] });
    const view = port.view("agt_worker");
    expect(view.entry("system/test")).toEqual(worker.entry("system/test"));
    expect(view.get("message/notice")).toBe("host notice");
    expect(view.snapshot().resident).toEqual(worker.snapshot().resident);
    expect(view.snapshot().warnings).toEqual(worker.snapshot().warnings);
    expect(port.view("main").entry("system/test")?.finalText).toBe("main default");
    worker.dispose();
    expect(port.view("agt_worker").entry("system/test")).toBeUndefined();
    // An inspect result stays a snapshot; it owns no registrations or subscriptions.
    expect(view.entry("system/test")?.finalText).toBe("worker default\n\nworker rule");
    main.dispose(); host.dispose();
  });

  it("keeps each Harness's context files apart and lets the Host read main's", () => {
    const hub = new ContextTextHub();
    const host = hub.host(), main = hub.harness(BASE_HARNESS_ID), worker = hub.harness("agt_worker");
    host.register(registration("message/notice", "from host"));
    main.register(registration("system/test", "default"));
    worker.register(registration("system/test", "default"));
    main.registerBundles([bundle("main rule")]);
    worker.registerBundles([bundle("worker rule")]);
    expect(main.get("system/test")).toBe("default\n\nmain rule");
    expect(worker.get("system/test")).toBe("default\n\nworker rule");
    expect(host.get("system/test")).toBe("default\n\nmain rule");
    // Host defaults reach every Harness; a Harness's own defaults reach no other Harness.
    expect(worker.get("message/notice")).toBe("from host");
    main.register(registration("message/only-main", "main only"));
    expect(() => worker.get("message/only-main")).toThrow(/Unknown/);
    expect(host.get("message/only-main")).toBe("main only");
  });

  it("a Harness's default does not replace another Harness's default of the same id", () => {
    const hub = new ContextTextHub();
    const a = hub.harness("a"), b = hub.harness("b");
    a.register(registration("tool/bash/description", "a text"));
    const removeB = b.register(registration("tool/bash/description", "b text"));
    expect(a.get("tool/bash/description")).toBe("a text");
    removeB();
    expect(() => b.get("tool/bash/description")).toThrow(/Unknown/);
    expect(a.get("tool/bash/description")).toBe("a text");
  });

  it("the latest batch of a Harness wins and an older live batch returns when it is removed", () => {
    const hub = new ContextTextHub();
    const main = hub.harness(BASE_HARNESS_ID), other = hub.harness("other");
    main.register(registration("system/test", "d"));
    const first = main.registerBundles([bundle("one")]);
    const second = main.registerBundles([bundle("two")]);
    other.registerBundles([bundle("other")]);
    expect(main.get("system/test")).toBe("d\n\ntwo");
    second();
    expect(main.get("system/test")).toBe("d\n\none");
    first();
    expect(main.get("system/test")).toBe("d");
  });

  it("notifies only the handles that can see a change", () => {
    const hub = new ContextTextHub();
    const main = hub.harness(BASE_HARNESS_ID), other = hub.harness("other"), host = hub.host();
    main.register(registration("system/test", "d"));
    other.register(registration("system/test", "d"));
    const mainSeen = vi.fn(), otherSeen = vi.fn(), hostSeen = vi.fn();
    main.subscribe(mainSeen); other.subscribe(otherSeen); host.subscribe(hostSeen);
    other.registerBundles([bundle("other rule")]);
    expect(otherSeen).toHaveBeenCalledTimes(1);
    expect(mainSeen).not.toHaveBeenCalled();
    expect(hostSeen).not.toHaveBeenCalled();
    main.registerBundles([bundle("main rule")]);
    expect(mainSeen).toHaveBeenCalledTimes(1);
    expect(hostSeen).toHaveBeenCalledTimes(1);
    expect(otherSeen).toHaveBeenCalledTimes(1);
  });

  it("disposing a handle withdraws what it registered and leaves other Harnesses alone", () => {
    const hub = new ContextTextHub();
    const main = hub.harness(BASE_HARNESS_ID), worker = hub.harness("worker");
    main.register(registration("system/test", "d"));
    worker.register(registration("system/test", "d"));
    worker.registerBundles([bundle("worker rule")]);
    const next = hub.harness("worker");
    expect(next.get("system/test")).toBe("d\n\nworker rule");
    worker.dispose();
    expect(() => next.get("system/test")).toThrow(/Unknown/);
    expect(main.get("system/test")).toBe("d");
    expect(() => worker.register(registration("system/other", "x"))).toThrow(/disposed/);
    worker.dispose();
  });

  it("a handle nobody listens to reads current texts after many changes, and a later subscriber is told only of new ones", () => {
    const hub = new ContextTextHub();
    const main = hub.harness(BASE_HARNESS_ID), worker = hub.harness("worker");
    const removes = Array.from({ length: 50 }, (_, index) => worker.register(registration(`system/t${index}`, `text ${index}`)));
    main.register(registration("system/test", "d"));
    const before = main.snapshot();
    for (const remove of removes) remove();
    expect(worker.list()).toEqual([]);
    expect(() => worker.get("system/t0")).toThrow(/Unknown/);
    const seen = vi.fn();
    main.subscribe(seen);
    expect(seen).not.toHaveBeenCalled();
    main.register(registration("system/other", "x"));
    expect(seen).toHaveBeenCalledTimes(1);
    expect(main.get("system/other")).toBe("x");
    expect(main.snapshot().version).toBeGreaterThanOrEqual(before.version);
  });

  it("previews against the viewer's own defaults", () => {
    const hub = new ContextTextHub();
    const a = hub.harness("a"), b = hub.harness("b");
    a.register(registration("system/test", "a default"));
    b.register(registration("system/test", "b default"));
    expect(a.preview([bundle("x")]).get("system/test")).toBe("a default\n\nx");
    expect(b.preview([bundle("x")]).get("system/test")).toBe("b default\n\nx");
  });

  it("rejects a Harness id that would collide with the Host's own owner tag", () => {
    expect(() => new ContextTextHub().harness("host")).toThrow(/Invalid Harness id/);
    expect(validate({ harnessId: "host" })).toBe(false);
    expect(validate({ harnessId: "agt_1" })).toBe(true);
    expect(validate({})).toBe(true);
    expect(validate({ harnessId: 1 })).toBe(false);
  });
});

describe("context-texts plugin over the Host port", () => {
  it("each mounted copy owns its handle: two Harness trees and the Host row do not interfere", async () => {
    const port = createContextTextsHostPort();
    const make = async (harnessId?: string) => {
      const ctx = new CordisContextClass();
      provideService(ctx, CONTEXT_TEXTS_HOST_PORT, port);
      await ctx.plugin({ apply: inner => apply(inner as never, harnessId === undefined ? {} : { harnessId }) });
      return { ctx, texts: getService(ctx, CONTEXT_TEXTS_SERVICE)! };
    };
    const host = await make(), main = await make(BASE_HARNESS_ID), worker = await make("agt_worker");
    main.texts.register(registration("system/test", "d"));
    worker.texts.register(registration("system/test", "d"));
    main.texts.registerBundles([bundle("main rule")]);
    worker.texts.registerBundles([bundle("worker rule")]);
    expect(host.texts.get("system/test")).toBe("d\n\nmain rule");
    expect(worker.texts.get("system/test")).toBe("d\n\nworker rule");
    await worker.ctx.fiber.dispose();
    expect(main.texts.get("system/test")).toBe("d\n\nmain rule");
    expect(host.texts.get("system/test")).toBe("d\n\nmain rule");
    // A new copy for the same Harness starts clean: the old copy took its registrations with it.
    const again = await make("agt_worker");
    expect(() => again.texts.get("system/test")).toThrow(/Unknown/);
  });

  it("a Harness copy without the Host port fails with a message naming the port", async () => {
    const ctx = new CordisContextClass();
    expect(() => apply(ctx as never, { harnessId: "agt_x" })).toThrow(/actspace\.host\.context-texts/);
  });
});
