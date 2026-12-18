import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn, type ChildProcess } from "node:child_process";
import { expect, it, vi } from "vitest";
import { openSshTunnel, sshExecutable } from "../ssh.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

it("selects the Windows system OpenSSH client without a PATH lookup", () => {
  expect(sshExecutable("win32", "D:\\System Root")).toBe("D:\\System Root\\System32\\OpenSSH\\ssh.exe");
  expect(sshExecutable("win32", "relative")).toBe("C:\\Windows\\System32\\OpenSSH\\ssh.exe");
  expect(sshExecutable("linux")).toBe("/usr/bin/ssh");
  expect(sshExecutable("darwin")).toBe("/usr/bin/ssh");
});

it("reports a missing system client without waiting for the exit of a process that never spawned", async () => {
  const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), exitCode: null, signalCode: null, kill: vi.fn() });
  vi.mocked(spawn).mockImplementationOnce(() => {
    queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
    return child as unknown as ChildProcess;
  });
  await expect(openSshTunnel("fixture", 4317)).rejects.toThrow("System OpenSSH client not found");
  expect(spawn).toHaveBeenCalledWith(sshExecutable(), expect.arrayContaining(["StrictHostKeyChecking=yes", "BatchMode=yes", "fixture"]), expect.objectContaining({ windowsHide: true }));
  expect(child.kill).not.toHaveBeenCalled();
}, 3000);
