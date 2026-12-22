import { getEventListeners } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createNodeSandboxHostPort, findBundledNono, repoNonoPath, spawnHostProcess } from "../node-ports.js";

describe("node sandbox host port", () => {
  it.runIf(process.platform === "win32").each([false, true])("starts the command in its long Windows workspace (launch receipt %s)", async gated => {
    const root = await mkdtemp(join(tmpdir(), "进程工作区 "));
    try {
      const cwd = join(root, ...Array(24).fill("项目归档 长目录 2026"));
      await mkdir(cwd, { recursive: true });
      await writeFile(join(cwd, "文件.txt"), "工作区已就绪");
      const child = spawnHostProcess({
        command: process.execPath, cwd, env: process.env,
        args: ["-e", "process.stdout.write(require('node:fs').readFileSync('文件.txt', 'utf8'))"],
        ...(gated ? { beforeStart: async () => async () => {} } : {}),
      });
      let result = "";
      child.onOutput(chunk => { result += chunk.text; });
      expect(await child.exited).toEqual({ exitCode: 0, signal: null });
      expect(result).toBe("工作区已就绪");
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
  });

  it("reports a missing working directory without emitting an uncaught pipe error", async () => {
    const root = await mkdtemp(join(tmpdir(), "missing-cwd-"));
    try {
      const child = spawnHostProcess({ command: process.execPath, args: ["-v"], cwd: join(root, "missing"), env: process.env });
      expect((await child.exited).startError).toMatch(/ENOENT/);
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
  });

  it("streams output and reports exit", async () => {
    const child = spawnHostProcess({ command: process.execPath, args: ["-e", "process.stdout.write('a\\n'); process.stderr.write('b'); process.exitCode = 4"], cwd: process.cwd(), env: process.env });
    const chunks: string[] = [];
    child.onOutput(chunk => chunks.push(`${chunk.stream}:${chunk.text}`));
    expect(await child.exited).toEqual({ exitCode: 4, signal: null });
    expect(chunks.sort()).toEqual(["stderr:b", "stdout:a\n"]);
  });

  it.skipIf(process.platform === "win32")("signals the whole process group, including descendants", async () => {
    const child = spawnHostProcess({ command: "/bin/sh", args: ["-c", "sleep 30 & sleep 30 & wait"], cwd: process.cwd(), env: process.env });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(child.groupAlive()).toBe(true);
    child.signalGroup("SIGKILL");
    expect((await child.exited).signal).toBe("SIGKILL");
    for (let i = 0; i < 20 && child.groupAlive(); i++) await new Promise(resolve => setTimeout(resolve, 50));
    expect(child.groupAlive()).toBe(false);
  });

  it.runIf(process.platform === "win32").each([false, true])("stops the Windows process tree (launch receipt %s)", async gated => {
    const program = [
      "const args = ['-e', 'setTimeout(() => {}, 15000)'];",
      "const child = require('node:child_process').spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true });",
      "child.on('spawn', () => console.log(process.pid, child.pid));",
    ].join(" ");
    const child = spawnHostProcess({
      command: process.execPath, args: ["-e", program], cwd: process.cwd(), env: {},
      ...(gated ? { beforeStart: async () => async () => {} } : {}),
    });
    let output = "";
    child.onOutput(chunk => { if (chunk.stream === "stdout") output += chunk.text; });
    try {
      for (let i = 0; i < 100 && !output.includes("\n"); i++) await delay(50);
      expect(output).toMatch(/^\d+ \d+\s*$/);
      expect(child.groupAlive()).toBe(true);
    } finally {
      child.signalGroup("SIGTERM");
      await child.pendingSignal;
    }
    expect((await child.exited).exitCode).not.toBe(0);
    expect(child.groupAlive()).toBe(false);
    const pids = new Set([child.pid!, ...output.trim().split(" ").map(Number)]);
    expect(pids.size).toBe(gated ? 3 : 2);
    for (const pid of pids) {
      for (let i = 0; i < 50; i++) {
        try { process.kill(pid, 0); } catch { break; }
        await delay(50);
      }
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
  }, 15_000);

  it("bounds probe runs", async () => {
    const port = createNodeSandboxHostPort({ nonoPath: "/opt/nono" });
    expect(port.resources).toEqual({ nonoPath: "/opt/nono" });
    expect(await port.run({ command: process.execPath, args: ["-e", "console.log('ok')"], cwd: process.cwd(), env: process.env, timeoutMs: 2_000 })).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "" });
    expect((await port.run({ command: process.execPath, args: ["-e", "setTimeout(() => {}, 5000)"], cwd: process.cwd(), env: process.env, timeoutMs: 50 })).error).toMatch(/timed out/);
    expect((await port.run({ command: resolve("/nonexistent/binary"), args: [], cwd: process.cwd(), env: process.env, timeoutMs: 1_000 })).error).toMatch(/ENOENT/);
  });

  it("stops a probe run when its signal aborts, long before its time limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "probe-cancel-"));
    try {
      const marker = join(root, "pid");
      const cancelled = new AbortController();
      const probe = { command: process.execPath, cwd: process.cwd(), env: process.env, timeoutMs: 120_000, signal: cancelled.signal };
      // One signal outlives many probes, so a run that ended on its own no longer listens to it.
      expect(await createNodeSandboxHostPort().run({ ...probe, args: ["-e", ""] })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(getEventListeners(cancelled.signal, "abort")).toHaveLength(0);
      // The process and the time limit both outlast this test, so only the abort can end the run in time.
      const run = createNodeSandboxHostPort().run({
        ...probe, args: ["-e", "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60_000)", marker],
      });
      let pid = 0;
      for (let i = 0; i < 200 && !pid; i++) { await delay(50); pid = Number(await readFile(marker, "utf8").catch(() => "")); }
      expect(pid).toBeGreaterThan(0);
      cancelled.abort();
      expect((await run).error).toBe("cancelled");
      for (let i = 0; i < 50; i++) {
        try { process.kill(pid, 0); } catch { break; }
        await delay(50);
      }
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
  }, 30_000);

  it("derives the secrets path from the Host's dataRoot, and has none without one", () => {
    expect(createNodeSandboxHostPort({ dataRoot: resolve("/data/actspace") }).secretsPath).toBe(resolve("/data/actspace/secrets.json"));
    expect(createNodeSandboxHostPort().secretsPath).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("finds only an absolute, executable bundled nono", async () => {
    const dir = await mkdtemp(join(tmpdir(), "find-nono-"));
    try {
      const plain = join(dir, "plain"); const executable = join(dir, "nono");
      await writeFile(plain, ""); await writeFile(executable, ""); await chmod(executable, 0o755); await mkdir(join(dir, "folder"));
      expect(findBundledNono([undefined, join(dir, "missing"), plain, join(dir, "folder"), "nono", executable])).toBe(executable);
      expect(findBundledNono([undefined, plain])).toBeUndefined();
      expect(repoNonoPath("/repo", "linux", "arm64")).toBe("/repo/dist/sandbox-components/linux-arm64/nono");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
