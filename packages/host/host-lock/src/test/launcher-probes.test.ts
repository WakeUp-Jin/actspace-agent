import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SessionWriterLease } from "@actspace/session-persistence-jsonl/writer-lease";
import { expect, it, onTestFinished } from "vitest";

// 桌面主进程做这两件事的时候窗口正在加载。每件事要查一次进程启动时间，Windows 上查一次就是启动一次 PowerShell：
// 同步地启动，主进程在它跑完之前什么都做不了（perf-backlog S12）。另起一个进程来做，是因为本进程的启动时间查过一次就记住了。
it("the launcher takes its lock and verifies a Host's record without starting a child process synchronously", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "host-lock-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const host = await SessionWriterLease.acquire({ sessionDir: join(root, "host-admin"), sessionId: "host", runtimeId: "desktop" });
  onTestFinished(() => host.dispose());
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import childProcess from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const blocking = [];
    let started = 0;
    for (const name of ["execFileSync", "execSync", "spawnSync"]) {
      const original = childProcess[name];
      childProcess[name] = (...args) => { blocking.push(name); return original(...args); };
    }
    const spawn = childProcess.ChildProcess.prototype.spawn;
    childProcess.ChildProcess.prototype.spawn = function (options) { started += 1; return spawn.call(this, options); };
    syncBuiltinESMExports();
    const { acquireDesktopLauncher, readHostOwner, verifyHostOwner } = await import("@actspace/host-lock");
    const launcher = await acquireDesktopLauncher(process.argv[1]);
    const owner = await readHostOwner(process.argv[1]);
    const verified = await verifyHostOwner(owner);
    await launcher.dispose();
    console.log(JSON.stringify({ owner, verified, launcherStartedAt: launcher.owner.startedAt > 0, blocking, started }));
  `, root], { encoding: "utf8" });
  expect(JSON.parse(stdout)).toEqual({
    owner: { dataRoot: root, launch: "desktop", pid: process.pid, startedAt: host.owner.startedAt, holderId: host.owner.nonce },
    verified: true, launcherStartedAt: true, blocking: [], started: 2,
  });
}, 60_000);
