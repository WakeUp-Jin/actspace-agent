import { expect, it, vi } from "vitest";
import { processStartedAt } from "../process-start.js";

const probe = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFileSync: probe }));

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
