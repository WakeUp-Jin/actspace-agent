import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { openSshTunnel } from "../../../packages/connections/connections/dist/ssh.js";
const { spawn, child } = vi.hoisted(() => {
  const child = { pid: 12345, exitCode: null as number | null, signalCode: null as string | null, kill: vi.fn() };
  return { spawn: vi.fn(), child };
});
vi.mock("node:child_process", () => ({ spawn }));
afterEach(() => vi.clearAllMocks());
it("stops the SSH process when cancelled during tunnel startup", async () => {
  const process = Object.assign(new EventEmitter(), child, { stderr: new EventEmitter() });
  process.kill.mockImplementation(() => { queueMicrotask(() => process.emit("exit", 0)); return true; });
  spawn.mockReturnValue(process);
  const controller = new AbortController();
  const pending = openSshTunnel("fixture", 4317, undefined, controller.signal);
  const rejected = expect(pending).rejects.toThrow("cancelled");
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
  controller.abort(new Error("cancelled")); await rejected;
  expect(process.kill).toHaveBeenCalledWith("SIGTERM");
});
