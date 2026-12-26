import { spawn } from "node:child_process";
import { cpus } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { nodeLoadGateHost, treeUsage, vmStatAvailableBytes } from "../machine-load.js";

describe("process tree usage", () => {
  const PS = [
    "    1     0   9000   0.0",
    "  100     1   2048   1.0",
    "  101   100 512000 150.0",
    "  102   101 256000  99.5",
    "  103   100   1024   0.0",
    "  200     1 100000  50.0",
    "  201   200 100000  50.0",
    "garbage line",
  ].join("\n");

  it("adds a root and all of its descendants", () => {
    const usage = treeUsage(PS, [100, 200]);
    expect(usage.get(100)).toEqual({ cpuCores: 2.505, rssBytes: (2048 + 512000 + 256000 + 1024) * 1024 });
    expect(usage.get(200)).toEqual({ cpuCores: 1, rssBytes: 200000 * 1024 });
  });

  it("leaves out a root that is no longer running", () => {
    expect(treeUsage(PS, [999]).size).toBe(0);
  });
});

describe("vm_stat available memory", () => {
  const VM_STAT = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                                3000.",
    "Pages active:                            400000.",
    "Pages inactive:                          200000.",
    "Pages speculative:                         1000.",
    "Pages throttled:                              0.",
    "Pages wired down:                        150000.",
    "Pages purgeable:                           6000.",
  ].join("\n");

  it("adds the pages the system can hand out without swapping", () => {
    expect(vmStatAvailableBytes(VM_STAT)).toBe((3000 + 200000 + 1000 + 6000) * 16384);
  });

  it("reports nothing for output it cannot read", () => {
    expect(vmStatAvailableBytes("")).toBeNull();
    expect(vmStatAvailableBytes("Mach Virtual Memory Statistics: (page size of 16384 bytes)")).toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("this machine", () => {
  it("measures a real process tree and what the machine has left", async () => {
    const host = nodeLoadGateHost();
    // A shell with a child: the child's memory has to be counted under the shell's pid.
    const child = spawn("/bin/sh", ["-c", "node -e 'setTimeout(() => {}, 20000)' & wait"], { stdio: "ignore", detached: true });
    try {
      await vi.waitFor(async () => {
        const usage = (await host.sample([child.pid as number]))?.get(child.pid as number);
        expect(usage?.rssBytes).toBeGreaterThan(20 * 1024 ** 2);
      }, { timeout: 8_000, interval: 200 });
      const load = await host.machine();
      expect(load.idleCores).toBeGreaterThanOrEqual(0);
      expect(load.idleCores).toBeLessThanOrEqual(cpus().length);
      expect(load.availableBytes).toBeGreaterThan(0);
      expect(load.availableBytes).toBeLessThanOrEqual(host.totalBytes);
    } finally {
      process.kill(-(child.pid as number), "SIGKILL");
    }
  }, 15_000);

  it("reports no process trees on Windows, where ps does not exist", async () => {
    expect(await nodeLoadGateHost("win32").sample([process.pid])).toBeNull();
  });
});
