import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { processStartedAt } from "../process-start.js";

const probe = vi.hoisted(() => vi.fn());
const later = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFileSync: probe, execFile: later }));
afterEach(() => { probe.mockReset(); later.mockReset(); });

function onPlatform(value: NodeJS.Platform) {
  const actual = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...actual, value });
  onTestFinished(() => { Object.defineProperty(process, "platform", actual); });
}
/** A module that has not asked about this process yet. */
async function fresh() {
  vi.resetModules();
  return { ...await import("../process-start.js"), ...await import("../writer-lease.js") };
}
/** Like a child process, the answer arrives on a later turn of the event loop, never during the call. */
function answers(...outputs: Array<string | Error>) {
  for (const output of outputs) {
    later.mockImplementationOnce((_file: string, _args: string[], _options: object, done: (error: Error | null, stdout: string) => void) => {
      setImmediate(() => { if (output instanceof Error) done(output, ""); else done(null, output); });
    });
  }
}
const PS_OUTPUT = "Sat Dec 12 10:01:02 2026";
const BORN = Date.UTC(2026, 11, 12, 10, 1, 2);

it("probes through the system PowerShell even when it isn't on PATH, without opening a console", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.stubEnv("SystemRoot", "D:\\System Root");
    probe.mockReturnValueOnce("1797070000000");
    expect(processStartedAt(process.pid + 1)).toBe(1797070000000);
    expect(probe).toHaveBeenCalledWith("D:\\System Root\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      expect.arrayContaining(["-NoProfile", "-NonInteractive"]), expect.objectContaining({ windowsHide: true }));
  } finally {
    vi.unstubAllEnvs();
    probe.mockClear();
    Object.defineProperty(process, "platform", platform);
  }
});

it("retries a denied self probe and uses the same OS time as an independent observer", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    probe.mockImplementationOnce(() => { throw new Error("denied"); })
      .mockReturnValueOnce("invalid")
      .mockReturnValue("Sat Dec 12 10:01:02 2026");
    expect(processStartedAt(process.pid)).toBeUndefined();
    expect(processStartedAt(process.pid)).toBeUndefined();
    const born = Date.UTC(2026, 11, 12, 10, 1, 2);
    expect(processStartedAt(process.pid)).toBe(born);
    expect(processStartedAt(process.pid)).toBe(born);
    expect(processStartedAt(process.pid + 1)).toBe(born);
    expect(probe).toHaveBeenCalledTimes(4);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("the probe that does not block runs the same command with the same limits and reads the answer the same way", async () => {
  onPlatform("win32");
  vi.stubEnv("SystemRoot", "D:\\System Root");
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const { processStartedAt, processStartedAtAsync } = await fresh();
  const other = process.pid + 1;
  probe.mockReturnValueOnce("1797070000000\r\n");
  answers("1797070000000\r\n", "not a number", new Error("timed out"));
  expect(processStartedAt(other)).toBe(1797070000000);
  expect(await processStartedAtAsync(other)).toBe(1797070000000);
  expect(await processStartedAtAsync(other)).toBeUndefined();
  expect(await processStartedAtAsync(other)).toBeUndefined();
  expect(await processStartedAtAsync(0)).toBeUndefined();
  const [file, args, blocking] = probe.mock.calls[0]!;
  expect(later.mock.calls.map(call => call.slice(0, 2))).toEqual([[file, args], [file, args], [file, args]]);
  expect(args.at(-1)).toContain(`GetProcessById(${other})`);
  const { stdio: _stdio, ...limits } = blocking;
  expect(later.mock.calls[0]![2]).toEqual(limits);
  expect(limits).toMatchObject({ timeout: 8_000, windowsHide: true });
  expect(probe).toHaveBeenCalledTimes(1);
});

it("questions about this process that arrive before the first answer share one probe, and the answer is kept for every later caller", async () => {
  onPlatform("darwin");
  const { processStartedAt, processStartedAtAsync } = await fresh();
  answers(PS_OUTPUT);
  const asked = [processStartedAtAsync(process.pid), processStartedAtAsync(process.pid), processStartedAtAsync(process.pid)];
  expect(later).toHaveBeenCalledTimes(1);
  expect(await Promise.all(asked)).toEqual([BORN, BORN, BORN]);
  expect(await processStartedAtAsync(process.pid)).toBe(BORN);
  expect(processStartedAt(process.pid)).toBe(BORN);
  expect(later).toHaveBeenCalledTimes(1);
  expect(probe).not.toHaveBeenCalled();
});

it("a failed probe of this process is not kept, whoever shared it: the next question probes again", async () => {
  onPlatform("darwin");
  const { processStartedAtAsync } = await fresh();
  answers(new Error("denied"), "invalid", PS_OUTPUT);
  expect(await Promise.all([processStartedAtAsync(process.pid), processStartedAtAsync(process.pid)])).toEqual([undefined, undefined]);
  expect(await processStartedAtAsync(process.pid)).toBeUndefined();
  expect(await processStartedAtAsync(process.pid)).toBe(BORN);
  expect(later).toHaveBeenCalledTimes(3);
  expect(probe).not.toHaveBeenCalled();
});

it("an answer found by the blocking probe while the other is still running is the one both keep", async () => {
  onPlatform("darwin");
  const { processStartedAt, processStartedAtAsync } = await fresh();
  answers(new Error("timed out"));
  probe.mockReturnValueOnce(PS_OUTPUT);
  const asked = processStartedAtAsync(process.pid);
  expect(processStartedAt(process.pid)).toBe(BORN);
  expect(await asked).toBe(BORN);
  expect(await processStartedAtAsync(process.pid)).toBe(BORN);
  expect(later).toHaveBeenCalledTimes(1);
  expect(probe).toHaveBeenCalledTimes(1);
});

// 桌面主进程拿启动租约时窗口正在加载，Windows 上查一次启动时间要启动一次 PowerShell：同步地查，这段时间窗口不动（perf-backlog S12）。
it("taking a lease asks without blocking, about this process and about the holder it finds", async () => {
  onPlatform("darwin");
  const sessionDir = await mkdtemp(join(tmpdir(), "lease-probe-"));
  onTestFinished(() => rm(sessionDir, { recursive: true, force: true }));
  const { SessionWriterLease } = await fresh();
  const holder = await SessionWriterLease.acquire({ sessionDir, sessionId: "s", runtimeId: "holder", pid: 4242, processStartedAt: () => BORN });
  onTestFinished(() => holder.dispose());
  answers(PS_OUTPUT, PS_OUTPUT);
  await expect(SessionWriterLease.acquire({ sessionDir, sessionId: "s", runtimeId: "contender", isProcessAlive: () => true }))
    .rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED", message: "Session s owned by runtime holder." });
  expect(later.mock.calls.map(call => call[1].join(" "))).toEqual([`-p ${process.pid} -o lstart=`, "-p 4242 -o lstart="]);
  await holder.dispose();
  const lease = await SessionWriterLease.acquire({ sessionDir, sessionId: "s", runtimeId: "contender" });
  onTestFinished(() => lease.dispose());
  expect(lease.owner).toMatchObject({ pid: process.pid, startedAt: BORN, runtimeId: "contender" });
  expect(later).toHaveBeenCalledTimes(2);
  expect(probe).not.toHaveBeenCalled();
});
