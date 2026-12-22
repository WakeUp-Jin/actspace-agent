import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it, onTestFinished } from "vitest";
import { processStartedAt, processStartedAtAsync } from "../process-start.js";

// 写锁的持有者记下自己的启动时间，来核对的进程再查一遍，两边不一定用同一种问法。
// 答案不是同一个数的话，还活着的持有者会被当成已经换了人。这里不替换子进程，问的是系统给的真答案。
it("both probes give one start time for a live process, and none once it has exited", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  onTestFinished(() => { child.kill(); });
  await once(child, "spawn");
  const pid = child.pid!;
  const blocking = processStartedAt(pid);
  expect(blocking).toBeGreaterThan(0);
  expect(await Promise.all([processStartedAtAsync(pid), processStartedAtAsync(pid)])).toEqual([blocking, blocking]);
  child.kill();
  await once(child, "close");
  expect(processStartedAt(pid)).toBeUndefined();
  expect(await processStartedAtAsync(pid)).toBeUndefined();
}, 60_000);
