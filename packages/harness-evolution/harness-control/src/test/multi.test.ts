import { afterEach, expect, it, vi } from "vitest";
import type { HarnessMountObservation } from "@actspace/boot";
import { HarnessControlError, type HarnessLaunch } from "../contracts.js";
import { cleanup, harness } from "./fixtures.js";

afterEach(async () => { vi.useRealTimers(); await cleanup(); });

const MINUTE = 60_000;
const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

it("with only the base, a turn gets the same Harness, lease and generation as before", async () => {
  const h = await harness(); let asked = 0;
  const control = await h.start(undefined, { selectionFor: () => { asked++; return undefined; } });
  const first = await control.acquire("main"); const second = await control.acquire("main");
  expect(first.harnessId).toBe("main"); expect(first.revision).toBe(1); expect(first.generationId).toBe(second.generationId);
  expect(first.scope.scopeKey).not.toBe(second.scope.scopeKey);
  expect(control.users()).toBe(2); expect(control.users("main")).toBe(2);
  expect(control.inspect().instances.map(item => item.harnessId)).toEqual(["main"]);
  await control.ensure("main");
  expect(asked).toBe(0);
  await first.release(); await second.release();
});

it("loads two ids side by side with their own plugin instances; unloading one leaves the other's running turn alone", async () => {
  const h = await harness(); const a = await h.bundle("a"); const b = await h.bundle("b");
  const control = await h.start(undefined, { selectionFor: id => ({ level: "approved", selection: h.selection([id === "agt_a" ? a : b]) } satisfies HarnessLaunch) });
  const leaseA = await control.acquire("agt_a"); const leaseB = await control.acquire("agt_b"); const base = await control.acquire("main");
  expect(leaseA.harnessId).toBe("agt_a"); expect(leaseB.harnessId).toBe("agt_b");
  expect(leaseA.generationId).not.toBe(leaseB.generationId);
  expect(leaseA.getService<{ read(): string }>("svc.a")?.read()).toBe("custom.a"); expect(leaseA.getService("svc.b")).toBeUndefined();
  expect(leaseB.getService<{ read(): string }>("svc.b")?.read()).toBe("custom.b"); expect(leaseB.getService("svc.a")).toBeUndefined();
  expect(base.getService("svc.a")).toBeUndefined();
  expect(leaseA.getService("reader")).not.toBe(leaseB.getService("reader"));
  expect(control.running("agt_a")).not.toEqual(control.running("agt_b"));
  expect(control.inspect("agt_a").current?.revision).toBe(1);
  // In use: refused. After release: unloaded, the other id's running turn and the base are untouched.
  expect(await control.unload("agt_a")).toBe(false);
  await leaseA.release();
  expect(await control.unload("agt_a")).toBe(true);
  expect(control.running("agt_a")).toBeUndefined(); expect(control.users("agt_b")).toBe(1);
  expect(leaseB.getService<{ read(): string }>("reader")?.read()).toBe("base");
  expect(await h.services(control, ["svc.b"], "agt_b")).toEqual({ "svc.b": "custom.b" });
  expect(() => control.unload("main")).toThrow(expect.objectContaining({ code: "BASE_NOT_UNLOADABLE" }));
  await leaseB.release(); await base.release();
});

it("an Agent Harness that cannot start blocks that Agent only, and the error names the Harness and the step", async () => {
  const h = await harness(); const ok = await h.bundle("ok"); const broken = await h.bundle("broken", true);
  let readable = false;
  const control = await h.start(undefined, { selectionFor: (id): HarnessLaunch => {
    if (id === "agt_nosel" && !readable) throw new Error("no approved state");
    if (id === "agt_broken") return { level: "pending", selection: h.selection([broken]) };
    return { level: "approved", selection: h.selection([ok]) };
  } });
  const nosel = await control.acquire("agt_nosel").catch(error => error);
  expect(nosel).toBeInstanceOf(HarnessControlError);
  expect(nosel).toMatchObject({ code: "PREPARE_FAILED", harnessId: "agt_nosel", step: "读取启动选择" });
  expect(nosel.message).toContain("agt_nosel"); expect(nosel.message).toContain("读取启动选择"); expect(nosel.message).toContain("no approved state");
  const bad = await control.ensure("agt_broken").catch(error => error);
  expect(bad).toMatchObject({ harnessId: "agt_broken", step: "挂载" });
  expect(bad.message).toContain("agt_broken"); expect(bad.message).toContain("custom.broken apply failed");
  expect(control.inspect("agt_broken").blocked).toContain("agt_broken");
  // Everyone else carries on.
  expect(control.inspect().blocked).toBe("");
  expect(await h.services(control, ["reader"], "main")).toEqual({ reader: "base" });
  expect(await h.services(control, ["svc.ok"], "agt_ok")).toEqual({ "svc.ok": "custom.ok" });
  // The failed id is tried again on its next use, and the block clears once it loads.
  readable = true;
  expect(await h.services(control, ["svc.ok"], "agt_nosel")).toEqual({ "svc.ok": "custom.ok" });
  expect(control.inspect("agt_nosel").blocked).toBe("");
});

it("a base that cannot start blocks the base only; an Agent's Harness still loads", async () => {
  const h = await harness(); let builds = 0;
  const control = await h.start(undefined, { builtin: async () => { if (builds++ === 0) throw new Error("built-in broke"); return h.options.builtin(); } });
  expect(control.inspect().blocked).toContain("built-in broke");
  await expect(control.acquire("main")).rejects.toMatchObject({ code: "RECOVERY_BLOCKED" });
  expect(await h.services(control, ["reader"], "agt_a")).toEqual({ reader: "base" });
});

it("unloads an Agent Harness after ten idle minutes, keeps one with users, and never unloads the base", async () => {
  const h = await harness(); const a = await h.bundle("a"); let loads = 0;
  const control = await h.start(undefined, { selectionFor: () => { loads++; return { level: "approved", selection: h.selection([a]) }; } });
  fakeClock();
  const lease = await control.acquire("agt_a"); expect(loads).toBe(1);
  await vi.advanceTimersByTimeAsync(30 * MINUTE);
  expect(control.running("agt_a")).toBeDefined();
  await lease.release();
  await vi.advanceTimersByTimeAsync(10 * MINUTE - 1000);
  expect(control.running("agt_a")).toBeDefined();
  // A new user restarts the count.
  const again = await control.acquire("agt_a"); await again.release();
  await vi.advanceTimersByTimeAsync(10 * MINUTE - 1000);
  expect(control.running("agt_a")).toBeDefined();
  await vi.advanceTimersByTimeAsync(1000);
  expect(control.running("agt_a")).toBeUndefined();
  expect(control.inspect().instances.filter(item => item.harnessId === "agt_a")).toEqual([]);
  expect(control.running("main")).toBeDefined();
  // Back on next use, under the same revision.
  const reloaded = await control.acquire("agt_a");
  expect(loads).toBe(2); expect(reloaded.revision).toBe(1); expect(control.inspect("agt_a").history).toHaveLength(1);
  await reloaded.release();
  await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
  expect(control.running("main")).toBeDefined(); expect(control.running("agt_a")).toBeUndefined();
});

it("a loaded Harness that no turn ever uses is unloaded too", async () => {
  const h = await harness(); const control = await h.start(); fakeClock();
  await control.ensure("agt_x"); expect(control.running("agt_x")).toBeDefined();
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(control.running("agt_x")).toBeUndefined();
});

it("loading a new Harness does not hold up another id's acquire", async () => {
  const h = await harness(); let release!: () => void; const slow = new Promise<void>(resolve => { release = resolve; });
  const control = await h.start(undefined, { selectionFor: async id => { if (id === "agt_slow") await slow; return undefined; } });
  const warm = await control.acquire("agt_fast"); await warm.release();
  const loading = control.acquire("agt_slow");
  let loaded = false; void loading.then(() => { loaded = true; });
  const base = await control.acquire("main"); const fast = await control.acquire("agt_fast"); const other = await control.acquire("agt_other");
  expect(loaded).toBe(false);
  release(); const lease = await loading;
  expect(lease.harnessId).toBe("agt_slow");
  for (const item of [base, fast, other, lease]) await item.release();
});

it("applies a change and waits for idleness per id", async () => {
  const h = await harness(); const bundle = await h.bundle("a"); const control = await h.start();
  const lease = await control.acquire("agt_a"); const baseLease = await control.acquire("main");
  const result = await control.applyInPlace(h.selection([bundle]), { edit: "e1" }, "agt_a");
  expect(result.ok).toBe(true);
  expect(lease.getService<{ read(): string }>("svc.a")?.read()).toBe("custom.a");
  expect(baseLease.getService("svc.a")).toBeUndefined();
  expect(control.inspect("agt_a").current?.revision).toBe(2); expect(control.inspect().current?.revision).toBe(1);
  let applied: string[] = [];
  control.onIdle(async () => { applied.push("base"); });
  control.onIdle(async () => { applied.push("agent"); }, undefined, "agt_a");
  await lease.release();
  const barrier = await control.acquire("agt_a"); expect(applied).toEqual(["agent"]);
  await barrier.release(); await baseLease.release();
  const base = await control.acquire("main"); expect(applied).toEqual(["agent", "base"]); await base.release();
});

it("reports each mount to the statistics observer under its own id and revision", async () => {
  const h = await harness(); const events: string[] = [];
  const control = await h.start(undefined, { observeMount: ({ harnessId }): HarnessMountObservation => ({
    observer: { observePlugin: () => undefined },
    activated: revision => { events.push(`${harnessId}@${revision}`); }, failed: () => { events.push(`${harnessId}:failed`); }, discarded: () => { events.push(`${harnessId}:discarded`); },
  }) });
  await control.ensure("agt_a"); await control.ensure("agt_b");
  expect(events.sort()).toEqual(["agt_a@1", "agt_b@1", "main@1"]);
  expect(await control.unload("agt_a")).toBe(true); await control.ensure("agt_a");
  // Unloaded and loaded again under the same revision: its manifest rows are written once (plan D2 item 12b).
  expect(events.filter(item => item.startsWith("agt_a"))).toEqual(["agt_a@1"]);
  expect(events.filter(item => item.startsWith("agt_b"))).toEqual(["agt_b@1"]);
});

it("asks the built-in Harness for the id being launched or edited, and for the base when none is named", async () => {
  const h = await harness(); const asked: (string | undefined)[] = []; const a = await h.bundle("a");
  const control = await h.start(undefined, { builtin: async harnessId => { asked.push(harnessId); return h.options.builtin(harnessId); }, selectionFor: () => ({ level: "builtin" } satisfies HarnessLaunch) });
  await (await control.acquire("agt_a")).release();
  expect(asked).toEqual(["main", "agt_a"]);
  asked.length = 0;
  expect((await control.applyInPlace(h.selection([a]), { edit: "e1" }, "agt_a")).ok).toBe(true);
  expect((await control.applyInPlace(h.selection([]), { edit: "e2" })).ok).toBe(true);
  expect(asked).toEqual(["agt_a", "main"]);
});

it("an Agent whose pending version does not load falls to its last good one; the hooks see each step and other Agents are untouched", async () => {
  const h = await harness(); const good = await h.bundle("good"); const broken = await h.bundle("broken", true); const other = await h.bundle("other");
  const events: string[] = [];
  const control = await h.start(undefined, {
    selectionFor: (id): HarnessLaunch => id === "agt_x" ? { level: "pending", selection: h.selection([broken]) } : { level: "approved", selection: h.selection([other]) },
    onLaunchFailed: (id, launch, error) => {
      events.push(`failed ${id} ${launch.level}: ${error instanceof Error ? error.message.slice(0, 20) : ""}`);
      return launch.level === "pending" ? { level: "last-good", selection: h.selection([good]) } : undefined;
    },
    onLaunched: (id, launch) => { events.push(`launched ${id} ${launch.level}`); },
  });
  expect(await h.services(control, ["svc.good"], "agt_x")).toEqual({ "svc.good": "custom.good" });
  expect(events).toEqual([expect.stringMatching(/^failed agt_x pending/), "launched agt_x last-good"]);
  expect(control.inspect("agt_x").blocked).toBe("");
  // Another Agent loads at its own level; the base is as before.
  expect(await h.services(control, ["svc.other"], "agt_y")).toEqual({ "svc.other": "custom.other" });
  expect(events).toContain("launched agt_y approved");
  expect(await h.services(control, ["reader"], "main")).toEqual({ reader: "base" });
  expect(events.filter(event => event.startsWith("failed"))).toHaveLength(1);
});

it("a pending version that fails with no lower level to offer blocks that Agent only; a failing bundle at a lower level is skipped without asking the hook", async () => {
  const h = await harness(); const broken = await h.bundle("broken", true);
  const asked: string[] = []; const launched: string[] = [];
  const control = await h.start(undefined, {
    selectionFor: (id): HarnessLaunch => ({ level: id === "agt_p" ? "pending" : "approved", selection: h.selection([broken]) }),
    onLaunchFailed: (id, launch) => { asked.push(`${id} ${launch.level}`); return undefined; },
    onLaunched: id => { launched.push(id); },
  });
  await expect(control.acquire("agt_p")).rejects.toMatchObject({ code: "PREPARE_FAILED", harnessId: "agt_p", step: "挂载" });
  expect(control.inspect("agt_p").blocked).toContain("agt_p");
  expect(asked).toEqual(["agt_p pending"]);
  // At the approved level the failing bundle is dropped and the Agent runs with what is left (here: the built-in Harness).
  expect(await h.services(control, ["reader"], "agt_q")).toEqual({ reader: "base" });
  expect(asked).toEqual(["agt_p pending"]);
  expect(launched).toEqual(["agt_q"]);
  expect(control.inspect("agt_q").blocked).toBe("");
});
