import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_CPU_CORES, commandKind, HEAVY_CPU_CORES, HEAVY_RSS_BYTES, isHeavy, LoadGate, MAX_WAIT_MS, memoryReserveBytes, RAMP_UP_MS, SAMPLE_INTERVAL_MS,
  type Admission, type CommandUsage, type LoadGateHost, type MachineLoad,
} from "../load-gate.js";

const GIB = 1024 ** 3;
const TOTAL = 16 * GIB;
const HEAVY: CommandUsage = { cpuCores: 6, rssBytes: 3 * GIB };
const LIGHT: CommandUsage = { cpuCores: 0.2, rssBytes: 50 * 1024 ** 2 };
const BUSY: MachineLoad = { idleCores: 0.1, availableBytes: 2 * GIB };
const ROOMY: MachineLoad = { idleCores: 6, availableBytes: 12 * GIB };

/** A machine the test drives: what each running pid uses, and what the machine has left. */
function machine() {
  const usage = new Map<number, CommandUsage>();
  const state = { load: BUSY as MachineLoad, samples: 0, sampleFails: false, unsupported: false };
  const host: LoadGateHost = {
    now: () => Date.now(),
    totalBytes: TOTAL,
    sample: async (pids) => {
      state.samples += 1;
      if (state.sampleFails) throw new Error("ps failed");
      if (state.unsupported) return null;
      return new Map(pids.flatMap((pid) => usage.has(pid) ? [[pid, usage.get(pid) as CommandUsage] as const] : []));
    },
    machine: async () => state.load,
  };
  return { host, usage, state };
}

const tick = (ms = SAMPLE_INTERVAL_MS) => vi.advanceTimersByTimeAsync(ms);

/** Runs `command` as `pid` until the gate has measured it once, then ends it. Leaves its measured use behind. */
async function learn(gate: LoadGate, usage: Map<number, CommandUsage>, command: string, pid: number, use: CommandUsage) {
  const admission = await gate.admit(command);
  usage.set(pid, use);
  const done = admission.started(pid);
  await tick();
  done();
  usage.delete(pid);
  await tick(0);
}

/** Whether the admission has been granted yet. */
function pending(promise: Promise<Admission>) {
  const box = { admitted: undefined as Admission | undefined, error: undefined as unknown };
  promise.then((value) => { box.admitted = value; }, (error) => { box.error = error; });
  return box;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("command kind", () => {
  it("ignores the directory change and variable assignments in front of the command", () => {
    expect(commandKind("cd /work/tree-a && CI=1 pnpm --filter @actspace/desktop test")).toBe("pnpm --filter @actspace/desktop test");
    expect(commandKind("cd '/work/tree b'; pnpm --filter @actspace/desktop test -- one.test.ts")).toBe("pnpm --filter @actspace/desktop test");
  });

  it("keeps different targets of one tool apart", () => {
    expect(commandKind("pnpm --filter @actspace/desktop test")).not.toBe(commandKind("pnpm --filter @actspace/shared test"));
  });

  it("stays short for a very long command", () => {
    expect(commandKind(`node -e "${"x".repeat(5_000)}"`).length).toBeLessThanOrEqual(160);
  });
});

describe("heavy", () => {
  it("is decided by either cores or memory", () => {
    expect(isHeavy(undefined)).toBe(false);
    expect(isHeavy(LIGHT)).toBe(false);
    expect(isHeavy({ cpuCores: HEAVY_CPU_CORES, rssBytes: 0 })).toBe(true);
    expect(isHeavy({ cpuCores: 0, rssBytes: HEAVY_RSS_BYTES })).toBe(true);
  });
});

describe("load gate", () => {
  it("starts a command it has never measured at once, even next to a heavy one", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    const heavy = await gate.admit("pnpm test");
    usage.set(2, HEAVY);
    heavy.started(2);

    expect((await gate.admit("cargo build")).waitedMs).toBe(0);
    expect(gate.state().waiting).toBe(0);
  });

  it("starts a command measured as light at once, even next to a heavy one", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    await learn(gate, usage, "git status", 2, LIGHT);
    usage.set(3, HEAVY);
    (await gate.admit("pnpm test")).started(3);

    expect((await gate.admit("git status")).waitedMs).toBe(0);
  });

  it("starts the first heavy command at once when nothing heavy is running", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);

    expect((await gate.admit("pnpm test")).waitedMs).toBe(0);
  });

  it("holds a second heavy command on a busy machine until the first one ends", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    const done = (await gate.admit("pnpm test")).started(2);

    const second = pending(gate.admit("pnpm test"));
    await tick(SAMPLE_INTERVAL_MS * 4);
    expect(second.admitted).toBeUndefined();
    expect(gate.state().waiting).toBe(1);

    done();
    await tick(0);
    expect(second.admitted?.waitedMs).toBe(SAMPLE_INTERVAL_MS * 4);
  });

  it("runs heavy commands side by side while the machine has room", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);
    await tick();
    state.load = ROOMY;

    const second = pending(gate.admit("pnpm test"));
    await tick(0);
    expect(second.admitted).toBeDefined();
  });

  it("counts what an admitted command has not used yet against the room that is left", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    // Room for one more: 3 GiB predicted + the reserve fits in 6 GiB, but not twice.
    state.load = { idleCores: 64, availableBytes: HEAVY.rssBytes + memoryReserveBytes(TOTAL) + GIB };
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);
    await tick();

    const second = pending(gate.admit("pnpm test"));
    const third = pending(gate.admit("pnpm test"));
    await tick(0);
    expect(second.admitted).toBeDefined();
    // The second has started but has not grown yet: the machine still reports the same room.
    usage.set(3, LIGHT);
    second.admitted?.started(3);
    await tick();
    expect(third.admitted).toBeUndefined();
  });

  it("holds a heavy command that needs more cores than are idle, and starts it once they are", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);
    await tick();
    state.load = { idleCores: HEAVY.cpuCores - 1, availableBytes: 12 * GIB };

    const second = pending(gate.admit("pnpm test"));
    await tick();
    expect(second.admitted).toBeUndefined();
    state.load = { idleCores: HEAVY.cpuCores, availableBytes: 12 * GIB };
    await tick();
    expect(second.admitted).toBeDefined();
  });

  it("admits only one of two heavy commands that arrive together", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);

    const first = pending(gate.admit("pnpm test"));
    const second = pending(gate.admit("pnpm test"));
    await tick(0);
    expect(first.admitted).toBeDefined();
    expect(second.admitted).toBeUndefined();
  });

  it("starts waiting commands in the order they arrived", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    await learn(gate, usage, "cargo build", 2, HEAVY);
    usage.set(3, HEAVY);
    const done = (await gate.admit("pnpm test")).started(3);
    const order: string[] = [];
    void gate.admit("cargo build").then((admission) => { order.push("cargo"); usage.set(4, HEAVY); admission.started(4); });
    void gate.admit("pnpm test").then(() => { order.push("pnpm"); });
    await tick();

    done();
    await tick(0);
    expect(order).toEqual(["cargo"]);
  });

  it("starts a waiting command after the longest wait even if the machine never frees up", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);

    const second = pending(gate.admit("pnpm test"));
    await tick(MAX_WAIT_MS - SAMPLE_INTERVAL_MS);
    expect(second.admitted).toBeUndefined();
    await tick(SAMPLE_INTERVAL_MS * 2);
    expect(second.admitted?.waitedMs).toBeGreaterThanOrEqual(MAX_WAIT_MS);
    expect(second.admitted?.waitedMs).toBeLessThanOrEqual(MAX_WAIT_MS + SAMPLE_INTERVAL_MS);
  });

  it("still lets a waiting command go after the longest wait when measuring fails", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);
    state.sampleFails = true;

    const second = pending(gate.admit("pnpm test"));
    await tick(MAX_WAIT_MS + SAMPLE_INTERVAL_MS);
    expect(second.admitted).toBeDefined();
  });

  it("waits for the running heavy command when the machine's load cannot be read", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    const done = (await gate.admit("pnpm test")).started(2);
    state.load = { idleCores: null, availableBytes: null };

    const second = pending(gate.admit("pnpm test"));
    await tick(SAMPLE_INTERVAL_MS * 3);
    expect(second.admitted).toBeUndefined();
    done();
    await tick(0);
    expect(second.admitted).toBeDefined();
  });

  it("drops a cancelled command from the queue and lets the next one through in its place", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    const done = (await gate.admit("pnpm test")).started(2);
    const controller = new AbortController();
    const cancelled = pending(gate.admit("pnpm test", controller.signal));
    const next = pending(gate.admit("pnpm test"));
    await tick();

    controller.abort();
    await tick(0);
    expect(cancelled.error).toBeDefined();
    expect(gate.state().waiting).toBe(1);

    done();
    await tick(0);
    expect(next.admitted).toBeDefined();
  });

  it("rejects at once when the call was already cancelled", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);
    const controller = new AbortController();
    controller.abort();

    await expect(gate.admit("pnpm test", controller.signal)).rejects.toBeDefined();
    expect(gate.state().waiting).toBe(0);
  });

  it("gives the place back when an admitted command never starts", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    const first = await gate.admit("pnpm test");
    const second = pending(gate.admit("pnpm test"));
    await tick();
    expect(second.admitted).toBeUndefined();

    first.abandoned();
    first.abandoned();
    await tick(0);
    expect(second.admitted).toBeDefined();
    // Returning the same place twice must not free a second one.
    const third = pending(gate.admit("pnpm test"));
    await tick();
    expect(third.admitted).toBeUndefined();
  });

  it("does not let the next one through on a fresh command's first, still small reading", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, LIGHT);
    (await gate.admit("pnpm test")).started(2);

    const second = pending(gate.admit("pnpm test"));
    await tick(RAMP_UP_MS - SAMPLE_INTERVAL_MS);
    expect(second.admitted).toBeUndefined();
  });

  it("keeps counting heavy commands that slow each other down below the heavy line", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, { cpuCores: ACTIVE_CPU_CORES, rssBytes: 400 * 1024 ** 2 });
    (await gate.admit("pnpm test")).started(2);

    const second = pending(gate.admit("pnpm test"));
    await tick(RAMP_UP_MS * 2);
    expect(second.admitted).toBeUndefined();
  });

  it("stops counting a heavy command that has gone idle, such as a dev server after its build", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm dev", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm dev")).started(2);
    await tick(RAMP_UP_MS);
    const second = pending(gate.admit("pnpm dev"));
    await tick();
    expect(second.admitted).toBeUndefined();

    // Idle, still holding its memory: the machine stays busy, yet nothing heavy is at work.
    usage.set(2, { cpuCores: 0.05, rssBytes: HEAVY.rssBytes });
    await tick();
    expect(second.admitted).toBeDefined();
  });

  it("stops holding room for a command that stayed below its last run once it has had time to grow", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    state.load = { idleCores: HEAVY.cpuCores + 1, availableBytes: 12 * GIB };
    usage.set(2, { cpuCores: ACTIVE_CPU_CORES, rssBytes: GIB });
    (await gate.admit("pnpm test")).started(2);

    const second = pending(gate.admit("pnpm test"));
    await tick(RAMP_UP_MS - SAMPLE_INTERVAL_MS);
    expect(second.admitted).toBeUndefined();
    await tick(SAMPLE_INTERVAL_MS * 2);
    expect(second.admitted).toBeDefined();
  });

  it("never holds a command where the process tree cannot be measured", async () => {
    const { host, usage, state } = machine();
    state.unsupported = true;
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    usage.set(2, HEAVY);
    (await gate.admit("pnpm test")).started(2);
    await tick();

    expect((await gate.admit("pnpm test")).waitedMs).toBe(0);
    expect(gate.state().profiles.size).toBe(0);
  });

  it("measures once per interval however many commands are running", async () => {
    const counts: number[] = [];
    for (const commands of [2, 40]) {
      const { host, usage, state } = machine();
      const gate = new LoadGate(host);
      for (let pid = 1; pid <= commands; pid += 1) {
        usage.set(pid, LIGHT);
        (await gate.admit(`task-${pid} run`)).started(pid);
      }
      await tick(SAMPLE_INTERVAL_MS * 10);
      counts.push(state.samples);
      gate.dispose();
    }
    expect(counts[1]).toBe(counts[0]);
    expect(counts[0]).toBeLessThanOrEqual(10);
  });

  it("stops measuring once nothing is running or waiting", async () => {
    const { host, usage, state } = machine();
    const gate = new LoadGate(host);
    await learn(gate, usage, "pnpm test", 1, HEAVY);
    const before = state.samples;

    await tick(SAMPLE_INTERVAL_MS * 20);
    expect(state.samples).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a bounded number of measured command kinds", async () => {
    const { host, usage } = machine();
    const gate = new LoadGate(host);
    const ends: Array<() => void> = [];
    for (let pid = 1; pid <= 260; pid += 1) {
      usage.set(pid, LIGHT);
      ends.push((await gate.admit(`task-${pid} run`)).started(pid));
    }
    await tick();
    for (const end of ends) end();

    expect(gate.state().profiles.size).toBe(200);
    expect(gate.state().running).toBe(0);
  });
});
