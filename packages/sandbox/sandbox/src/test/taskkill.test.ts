import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { createNodeSandboxHostPort, spawnHostProcess } from "../node-ports.js";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

const spec = { command: "probe.exe", args: [], cwd: process.cwd(), env: {} };
function windowsProcess<T>(start: () => T) {
  const child = Object.assign(new EventEmitter(), {
    pid: 42, exitCode: null, signalCode: null, kill: vi.fn(),
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  execFile.mockClear();
  const platform = process.platform;
  // Only the synchronous spawn reads the platform. No real processes are launched.
  Object.defineProperty(process, "platform", { value: "win32" });
  try { return { child, run: start() }; }
  finally { Object.defineProperty(process, "platform", { value: platform }); }
}

it("keeps the probe pending after leader exit until asynchronous taskkill completes", async () => {
  const { child, run } = windowsProcess(() => createNodeSandboxHostPort().run({ ...spec, timeoutMs: 5 }));
  const done = vi.fn();
  void run.then(done);
  await vi.waitFor(() => expect(execFile).toHaveBeenCalledOnce());
  expect(execFile).toHaveBeenCalledWith(expect.stringMatching(/taskkill\.exe$/), ["/T", "/F", "/PID", "42"],
    { windowsHide: true, timeout: 5000 }, expect.any(Function));
  child.emit("close", 1, null);
  await setImmediate();
  expect(done).not.toHaveBeenCalled();
  execFile.mock.calls[0][3](null);
  expect(await run).toMatchObject({ exitCode: 1, error: "timed out after 5ms" });
  expect(child.kill).not.toHaveBeenCalled();
});

it("stops the probe with taskkill when its signal aborts, and starts none for a signal that already has", async () => {
  const cancelled = new AbortController();
  const { child, run } = windowsProcess(() => createNodeSandboxHostPort().run({ ...spec, timeoutMs: 60_000, signal: cancelled.signal }));
  cancelled.abort();
  await vi.waitFor(() => expect(execFile).toHaveBeenCalledOnce());
  expect(execFile.mock.calls[0].slice(0, 2)).toEqual([expect.stringMatching(/taskkill\.exe$/), ["/T", "/F", "/PID", "42"]]);
  child.emit("close", 1, null);
  execFile.mock.calls[0][3](null);
  expect(await run).toMatchObject({ exitCode: 1, error: "cancelled" });
  spawn.mockClear();
  expect(await createNodeSandboxHostPort().run({ ...spec, timeoutMs: 60_000, signal: cancelled.signal }))
    .toEqual({ exitCode: null, stdout: "", stderr: "", error: "cancelled" });
  expect(spawn).not.toHaveBeenCalled();
});

it("shares in-flight taskkill and still stops the owned child on failure", async () => {
  const { child, run } = windowsProcess(() => spawnHostProcess(spec));
  run.signalGroup("SIGTERM");
  const first = run.pendingSignal;
  run.signalGroup("SIGKILL");
  expect(run.pendingSignal).toBe(first);
  expect(execFile).toHaveBeenCalledOnce();
  expect(child.kill).not.toHaveBeenCalled();
  execFile.mock.calls[0][3](new Error("restricted"));
  await first;
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  child.emit("close", 1, null);
  await run.exited;
});
