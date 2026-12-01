import { afterEach, expect, it } from "vitest";
import { cleanup, harness } from "./fixtures.js";
afterEach(cleanup);

it("waits for both conversations without blocking new reads, then changes before the queued message", async () => {
  const h = await harness(); const control = await h.start();
  const parent = await control.acquire("main"); const other = await control.acquire("main");
  const bundle = await h.bundle("a"); let applied = false;
  control.onIdle(async apply => { expect(control.users()).toBe(0); expect((await apply(h.selection([bundle]), { edit: "idle" })).ok).toBe(true); applied = true; });
  const reading = await control.acquire("main"); await reading.release();
  await parent.release(); expect(applied).toBe(false); expect(control.users()).toBe(1);
  await other.release();
  const next = await control.acquire("main");
  expect(applied).toBe(true); expect(next.revision).toBe(2); expect(next.getService("svc.a")).toBeDefined();
  await next.release();
});

it("rechecks idle inside the queue and preserves the request if a previously queued acquire wins", async () => {
  const h = await harness(); const control = await h.start(); const held = await control.acquire("main");
  let calls = 0; control.onIdle(async () => { calls++; });
  const acquiring = control.acquire("main"); await held.release();
  const next = await acquiring; expect(calls).toBe(0);
  await next.release(); const barrier = await control.acquire("main"); expect(calls).toBe(1); await barrier.release();
});

it("cancels idle work and closes while a holder is still running", async () => {
  const h = await harness(); const control = await h.start(); const held = await control.acquire("main");
  let calls = 0; const cancel = control.onIdle(async () => { calls++; }); cancel();
  const closing = control.close(); await held.release(); await closing; expect(calls).toBe(0);
});


it("a background child keeps its own lease after the parent turn finishes", async () => {
  const h = await harness(); const control = await h.start();
  const parent = await control.acquire("main");
  const child = await control.acquireForScope(parent.scope);
  let applied = false;
  control.onIdle(async () => { applied = true; });
  await parent.release();
  const reading = await control.acquire("main"); await reading.release();
  expect(control.users()).toBe(1); expect(applied).toBe(false);
  await child.release();
  const barrier = await control.acquire("main"); expect(applied).toBe(true); await barrier.release();
});

it("a turn paused at approval keeps its lease until the approval completes", async () => {
  const h = await harness(); const control = await h.start(); const lease = await control.acquire("main");
  let approve!: () => void; let applied = false;
  const approval = new Promise<void>(resolve => { approve = resolve; });
  const turn = approval.then(() => lease.release());
  control.onIdle(async () => { applied = true; });
  const another = await control.acquire("main"); await another.release();
  expect(control.users()).toBe(1); expect(applied).toBe(false);
  approve(); await turn;
  const barrier = await control.acquire("main"); expect(applied).toBe(true); await barrier.release();
});
