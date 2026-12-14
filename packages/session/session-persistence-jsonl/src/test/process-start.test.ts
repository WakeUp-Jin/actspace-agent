import { expect, it, vi } from "vitest";
import { processStartedAt } from "../process-start.js";

const probe = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFileSync: probe }));

it("does not open a console when probing a Windows writer", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    probe.mockReturnValueOnce("1797070000000");
    expect(processStartedAt(process.pid + 1)).toBe(1797070000000);
    expect(probe).toHaveBeenCalledWith("powershell.exe", expect.any(Array), expect.objectContaining({ windowsHide: true }));
  } finally {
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
