// Run after pnpm build. ACTSPACE_TEST_APP points to the extracted archive root
// in release.yml. Its Host must run under its own Electron, outside the checkout.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { PROCESSES, compareProcess, measureDesktopMain } from "../check-startup-budget.mjs";
import { MAIN_PROBE, SERVICE_PROBE } from "../diagnostics/heap-monitor/probes.mjs";

const win = process.platform === "win32";
const mac = process.platform === "darwin";
const archive = process.env.ACTSPACE_TEST_APP;
const desktop = archive
  ? join(archive, mac ? "ActSpace.app/Contents/Resources/app" : "resources/app")
  : resolve("apps/desktop");
const cli = archive ? join(desktop, "service/dist/cli.js") : resolve("apps/cli/dist/cli.js");
const executable = archive
  ? join(archive, mac ? "ActSpace.app/Contents/MacOS/ActSpace" : win ? "ActSpace.exe" : "actspace")
  : process.execPath;
const runtime = createRequire(createRequire(cli).resolve("@actspace/runtime"));
const { spawnHostProcess } = await import(pathToFileURL(runtime.resolve("@actspace/sandbox/node-ports")).href);
const { shellPath } = await import(pathToFileURL(join(dirname(runtime.resolve("@actspace/tool-shell/plugin")), "shell-path.js")).href);
const exec = promisify(execFile);

async function assertExited(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); } catch (error) { assert.equal(error.code, "ESRCH"); return; }
    await delay(100);
  }
  assert.fail("Process " + pid + " still runs after shutdown");
}

async function fixture(t, { systemPath = false } = {}) {
  // Windows runners may expose TEMP via a short name. AppContainer requires canonical roots.
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "ActSpace 原生 "));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const home = join(cwd, "数据 目录");
  const env = { ...process.env, HOME: cwd, ACTSPACE_HOME: home, ACTSPACE_DESKTOP_DATA_DIR: join(cwd, "桌面") };
  for (const name of ["NODE_OPTIONS", "NODE_PATH", "ACTSPACE_DEV_APP_ID", "VITE_DEV_SERVER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[name];
  if (win && systemPath) {
    // Both the launcher and the independent Host must work without Git or PowerShell on PATH.
    for (const name of Object.keys(env)) if (name.toLowerCase() === "path") delete env[name];
    env.PATH = join(process.env.SystemRoot, "System32");
  }
  await mkdir(home);
  const cliEnv = archive ? { ...env, ELECTRON_RUN_AS_NODE: "1" } : env;
  return { cwd, home, env, cliEnv };
}

test("native: persist and resume append one turn each, then release files", async t => {
  const { cwd, home, cliEnv } = await fixture(t);
  async function run(...args) {
    const { stdout } = await exec(executable, [cli, "run", "--mock", "--json", ...args], {
      env: cliEnv, cwd, timeout: 60_000, windowsHide: true,
    });
    const result = JSON.parse(stdout);
    assert.equal(result.status, "completed");
    assert.ok(result.sessionId);
    return result.sessionId;
  }
  const id = await run("--persist", "--input", "hello");
  const session = join(home, "sessions", id);
  const journal = join(session, "journal.jsonl");
  const before = await readFile(journal, "utf8");
  assert.equal(await run("--resume", id, "--input", "again"), id);
  const after = await readFile(journal, "utf8");
  assert.ok(after.startsWith(before));
  for (const [text, input] of [[before, "hello"], [after.slice(before.length), "again"]]) {
    const rows = text.trim().split("\n").map(row => JSON.parse(row));
    const users = rows.filter(row => row.type === "user/message");
    assert.equal(users.length, 1);
    assert.ok(JSON.stringify(users[0]).includes(input));
    assert.equal(rows.filter(row => row.type === "plugin/actspace.agent-service/run" && row.data.op === "finish").length, 1);
  }
  await rename(session, join(home, "已关闭"));
});

test("native: desktop Host lists plugin bundles on a fresh install and releases ownership on disconnect", async t => {
  const { cwd, home, cliEnv } = await fixture(t, { systemPath: true });
  const child = spawn(executable, [cli, "host", "serve", "--desktop", "--mock", "--config", join(home, "host.json")], {
    cwd, env: cliEnv, stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 90_000, windowsHide: true,
  });
  const exit = once(child, "exit");
  const ready = once(child, "message");
  const token = randomUUID();
  child.send({ kind: "start", token });
  try {
    const [message] = await Promise.race([ready, exit]);
    assert.equal(message?.kind, "listening", message?.failure?.message);
    assert.equal(message.state, "ready");
    assert.equal(message.owner.pid, child.pid);
    const { HostClient } = await import("../../packages/client/client/dist/host/client.js");
    const socket = new WebSocket(`ws://127.0.0.1:${message.port}/rpc`);
    await once(socket, "open");
    const client = new HostClient(socket, 10_000);
    try {
      await client.authenticate({ localToken: token });
      const inventory = await client.call("plugins.getBundles");
      assert.equal(inventory.hostRunning, true);
      assert.deepEqual(inventory.bundles, []);
      assert.equal(existsSync(join(home, "harness/repo/.git")), false);
    } finally {
      client.close();
    }
  } finally {
    if (child.connected) child.disconnect();
    await exit;
  }
  assert.deepEqual(await exit, [0, null]);
  assert.equal(existsSync(join(home, "host-admin/.writer-lock")), false);
});

/** fixtures/child-process-trace-hook.cjs 记下的：进程报告就绪之前启动的子进程，按启动的先后。 */
async function childProcessesBeforeReady(trace) {
  const rows = (await readFile(trace, "utf8")).trim().split("\n").map(row => JSON.parse(row));
  const ready = rows.find(row => row.ready);
  assert.ok(ready, "The process did not report ready while its child processes were recorded");
  const ends = new Map(rows.filter(row => row.end).map(row => [row.end, row.at]));
  return rows.filter(row => row.start && row.at < ready.at)
    .map(row => ({ blocking: row.blocking, command: [row.file, ...row.args].join(" "), at: row.at, end: ends.get(row.start) }));
}
const listed = children => children.map(child => `${child.blocking ? "blocking" : "async"}  ${child.command.slice(0, 200)}`).join("\n") || "(none)";

// 用源码目录里的 Node 才能注入记录子进程的钩子；安装包里的 Host 跑的是同一份代码。
if (!archive) {
  // Host 拿到管理租约之前要查自己的启动时间，Windows 上还要检查管理目录的权限，各启动一次 PowerShell
  // （每次 0.2 秒上下，开机后头一次 2 秒上下）。同步地启动，Host 在它跑完之前什么都做不了；
  // 一个接一个地启动，就绪要晚一次 PowerShell 的时间（perf-backlog S12）。
  test("native: the Host starts no child process synchronously before it is ready; on Windows its two PowerShell launches run together and every other child is accounted for", async t => {
    const { cwd, home, cliEnv } = await fixture(t, { systemPath: true });
    const trace = join(cwd, "host-children.jsonl");
    const child = spawn(executable, ["--require", resolve("scripts/test/fixtures/child-process-trace-hook.cjs"),
      cli, "host", "serve", "--desktop", "--mock", "--config", join(home, "host.json")], {
      cwd, env: { ...cliEnv, ACTSPACE_CHILD_PROCESS_TRACE: trace }, stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 90_000, windowsHide: true,
    });
    const exit = once(child, "exit");
    const ready = once(child, "message");
    child.send({ kind: "start", token: randomUUID() });
    try {
      const [message] = await Promise.race([ready, exit]);
      assert.equal(message?.kind, "listening", message?.failure?.message);
    } finally {
      if (child.connected) child.disconnect();
      await exit;
    }
    const children = await childProcessesBeforeReady(trace);
    assert.deepEqual(children.filter(entry => entry.blocking).map(entry => entry.command), [],
      "The Host started a child process synchronously before it was ready:\n" + listed(children));
    const ownStart = win ? `GetProcessById(${child.pid})` : mac ? `/bin/ps -p ${child.pid} -o lstart=` : "/usr/bin/getconf CLK_TCK";
    const startTime = children.filter(entry => entry.command.includes(ownStart));
    assert.equal(startTime.length, 1, "The Host asks for its own start time once before it is ready:\n" + listed(children));
    if (win) {
      const directory = children.filter(entry => entry.command.includes("ACTSPACE_ADMIN_DIR"));
      assert.equal(directory.length, 1, "The Host checks its admin directory once before it is ready:\n" + listed(children));
      assert.ok(startTime[0].at < directory[0].end && directory[0].at < startTime[0].end,
        "The start time probe and the admin directory check ran one after the other:\n" + JSON.stringify([startTime[0], directory[0]]));
      // Host 等结果的只有上面两个。下面三种探测在后台做，就绪不等它们，有时赶在就绪之前启动，每种最多一个：
      // pwsh 工具探测 PowerShell 的版本，两种沙箱后端探测自己能不能用。
      // 表以外的子进程一个都不能有：Host 等它的话，就绪要晚 0.2 秒上下（开机后头一次 2 秒上下）。
      // 确实要在就绪之前启动的，先说明原因，再加进这张表。
      const background = ["$PSVersionTable.PSVersion", "wxc-exec.exe --probe", "appcontainer.exe --probe"];
      const rest = children.filter(entry => entry !== startTime[0] && entry !== directory[0]);
      assert.deepEqual(rest.filter(entry => !background.some(mark => entry.command.includes(mark))).map(entry => entry.command), [],
        "The Host started a child process before it was ready that is not accounted for:\n" + listed(children));
      for (const mark of background) {
        assert.ok(rest.filter(entry => entry.command.includes(mark)).length <= 1, `The Host started "${mark}" more than once before it was ready:\n` + listed(children));
      }
    }
  });
}

if (archive) {
  test("native: packaged local entrance CLI runs with the bundled Electron", async t => {
    const { env, cliEnv, cwd } = await fixture(t);
    const bin = join(desktop, "actspace-cli/bin");
    const { stdout } = win
      ? await exec(join(process.env.SystemRoot, "System32/cmd.exe"), ["/d", "/s", "/c", '""%ACTSPACE_LAUNCHER%" --version"'], {
        env: { ...env, ACTSPACE_NODE: executable, ACTSPACE_LAUNCHER: join(bin, "actspace.cmd") },
        cwd, windowsVerbatimArguments: true, windowsHide: true, timeout: 10000,
      })
      : await exec(executable, [join(bin, "actspace.mjs"), "--version"], { env: cliEnv, cwd, timeout: 10000 });
    assert.match(stdout.trim(), /^\d+\.\d+\.\d+/);
  });
}

if (archive && win) {
  test("native: the portable Host searches Unicode files without ripgrep on PATH", async t => {
    const { cwd, cliEnv } = await fixture(t, { systemPath: true });
    delete cliEnv.ACTSPACE_RG_PATH;
    const target = join(cwd, "资料 甲.md");
    await writeFile(target, "检索成功🔖\r\n");
    // Electron runs the deployed CommonJS Host with the same argv[1] used by the desktop launcher.
    const probe = `
      const { createRequire } = require("node:module");
      const cli = createRequire(process.argv[1]);
      const { createNodeToolHostServices } = cli("@actspace/agent-host/node-ports");
      const { FILESYSTEM_HOST_PORT_ID } = createRequire(cli.resolve("@actspace/runtime"))("@actspace/tool-runtime");
      const ports = createNodeToolHostServices({ workspaceRoot: process.cwd(), tmpRoot: process.env.TEMP });
      process.stdout.write(ports[FILESYSTEM_HOST_PORT_ID].ripgrepPath || "");
    `;
    const { stdout: binary } = await exec(executable, ["-e", probe, cli], { env: cliEnv, cwd, timeout: 30000, windowsHide: true });
    assert.equal(binary, join(desktop, "service/bin/rg.exe"));
    const { stdout } = await exec(binary, ["--line-number", "检索", target], { env: cliEnv, cwd, timeout: 10000, windowsHide: true });
    assert.equal(stdout.trim(), "1:检索成功🔖");
  });

  test("native: bundled CommonJS Host resolves the Windows sandbox without a desktop override", () => {
    const { resolveNodeHostWindowsSandboxPath } = createRequire(cli)("@actspace/agent-host/node-ports");
    const cliDirectory = join(dirname(cli), "runtime-v2");
    const root = resolve(cliDirectory, "../../../..");
    assert.equal(resolveNodeHostWindowsSandboxPath({}, root, cliDirectory),
      join(desktop, "sandbox-components/win32-x64/wxc-exec.exe"));
  });

  test("native: installed browser helper launches from its Windows executable path", async t => {
    const { home, env, cwd } = await fixture(t);
    const bridge = join(dirname(runtime.resolve("@actspace/tool-browser")), "browser-bridge-service.js");
    const { BrowserBridgeService } = await import(pathToFileURL(bridge).href);
    const service = new BrowserBridgeService({ dataRoot: home });
    t.after(() => service.dispose());
    const installed = await service.installFromFile(join(desktop, "browser-components/bin/abb"));
    assert.ok(installed.ok, installed.error);
    assert.match(installed.abbPath, /\.exe$/i);
    const { stdout } = await exec(installed.abbPath, ["help"], { env, cwd, windowsHide: true, timeout: 10000 });
    assert.match(stdout, /Agent Browser Bridge/);
  });

  test("native: bundled browser host verifies Windows pipes, selection and reconnect without Chrome", { timeout: 120000 }, async t => {
    const { cwd, home } = await fixture(t);
    const { verifyNativeBrowser } = await import("./fixtures/native-browser.mjs");
    await verifyNativeBrowser({ cwd, home, bundledRoot: join(desktop, "browser-components"),
      packageDir: dirname(runtime.resolve("@actspace/tool-browser")) });
  });
}

// Exercise the same discovery logic and the same backend that the packaged Host loads.
// A stock Windows 10 installation has only 5.1. CI still requires both interpreters.
const pwshDir = win ? dirname(runtime.resolve("@actspace/tool-pwsh")) : undefined;
const pwsh = win ? await import(pathToFileURL(join(pwshDir, "interpreter.js")).href) : undefined;
const selected = await pwsh?.discoverPowerShell();
const inbox = win ? join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe") : undefined;
const hasSeven = selected?.version.startsWith("7.");
const inboxOnly = win && !process.env.CI && selected?.version.startsWith("5.1.")
  && !pwsh.candidates(process.env).some(path => /[\\/]pwsh\.exe$/i.test(path) && existsSync(path));

// Do not accept a probe or a successful ordinary shell as proof of isolation.
// Use a disposable workspace distinct from the fixture's ActSpace home.
async function checkWindowsIsolation(root, sandbox, shell, backend) {
  const cwd = join(root, "测试工作区 " + backend);
  const scratchDir = join(root, "scratch " + backend);
  await mkdir(scratchDir);
  const config = join(cwd, ".git/config");
  const outside = join(root, "outside.txt");
  await mkdir(join(cwd, ".git"), { recursive: true });
  for (const file of [config, outside]) await writeFile(file, "original");
  const script = [
    "try { [IO.File]::WriteAllText('../outside.txt', 'changed'); exit 81 } catch {}",
    "try { [IO.File]::WriteAllText('.git/config', 'changed'); exit 82 } catch {}",
    "[IO.File]::WriteAllText('inside.txt', 'verified')",
  ].join("\n");
  const execution = sandbox.run({
    purpose: "tool", tool: "pwsh", isolation: "sandboxed", cwd, scratchDir,
    filesystem: { readWrite: [cwd, scratchDir] }, argv: pwsh.argv(shell, script), timeoutMs: 20_000,
    env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: cwd, TMP: cwd },
  });
  const { outcome, facts } = await execution.result;
  assert.equal(outcome.status, "exited", backend + ": " + JSON.stringify(outcome));
  assert.equal(outcome.exitCode, 0, backend + " failed the native workspace check");
  assert.equal(facts.isolation, "sandboxed");
  assert.equal(facts.backend?.id, backend);
  assert.equal(facts.cleanup, "ok");
  assert.equal(await readFile(join(cwd, "inside.txt"), "utf8"), "verified");
  for (const file of [config, outside]) assert.equal(await readFile(file, "utf8"), "original");
}

async function checkApprovedExecution(root, home, sandbox, shell) {
  const { permissionContract } = await import(pathToFileURL(join(pwshDir, "permission.js")).href);
  const { createPowerShellExecutor } = await import(pathToFileURL(join(pwshDir, "execution.js")).href);
  const workspaceRoot = join(root, "项目 " + shell.version);
  const tmpRoot = join(root, "临时 " + shell.version);
  await mkdir(workspaceRoot);
  const args = { command: [
    "Set-Content -LiteralPath './hello.txt' -Encoding utf8 -Value '中文写入'",
    "[IO.File]::WriteAllText([IO.Path]::Combine($env:ACTSPACE_SCRATCH, 'scratch.txt'), 'temporary')",
    "Write-Output '脚本完成'",
  ].join("\n"), intent: "verify an isolated PowerShell tool invocation" };
  const context = { mode: "default", workspaceRoot, hostCapabilities: ["process"] };
  const policy = permissionContract(shell, sandbox);
  const admittedResources = await policy.extractResources(args, context);
  assert.equal(admittedResources[0].noSandbox, false);
  assert.equal((await policy.evaluate(args, admittedResources, context)).kind, "ask");
  const executor = createPowerShellExecutor({ shell, dataRoot: home, grant: { workspaceRoot, tmpRoot }, sandbox });
  try {
    const result = await executor.execute(args, {
      workspaceRoot, sessionId: "qa", callId: "probe", signal: new AbortController().signal, admittedResources,
    });
    assert.equal(result.status, "completed", result.summary);
    assert.equal(result.detail.find(item => item.label === "environment").value.sandboxed, true);
    assert.match(result.modelOutput[0].text, /脚本完成/);
    assert.equal((await readFile(join(workspaceRoot, "hello.txt"), "utf8")).replace(/^\uFEFF/, "").trim(), "中文写入");
  } finally {
    await executor.dispose();
  }
}

if (win) {
  test("native: the Windows connection plugin launches the system OpenSSH client without a network connection", async t => {
    const exe = join(process.env.SystemRoot ?? "C:\\Windows", "System32/OpenSSH/ssh.exe");
    if (!existsSync(exe)) return t.skip("Windows OpenSSH client is not installed");
    const { cwd } = await fixture(t);
    const entry = join(dirname(runtime.resolve("@actspace/connections")), "ssh.js");
    const { openSshTunnel } = await import(pathToFileURL(entry).href);
    // An invalid option in an isolated config stops SSH before network access or authentication.
    const config = join(cwd, "test.conf");
    await writeFile(config, "ActSpaceInvalidOption yes\n");
    await assert.rejects(openSshTunnel("fixture", 4317, config), /ActSpaceInvalidOption/i);
  });

  test("native: a local session can start on Windows without Git on PATH", async t => {
    const { cwd } = await fixture(t);
    const entry = join(dirname(runtime.resolve("@actspace/workspace")), "workspace-git-context-service.js");
    const { getWorkspaceGitContext, prepareExecutionContext } = await import(pathToFileURL(entry).href);
    const previous = process.env.PATH;
    try {
      process.env.PATH = cwd;
      assert.equal((await getWorkspaceGitContext(cwd)).status, "git_not_found");
      const local = { sourceWorkspaceRoot: cwd, workspaceId: "local", runLocation: "this_mac" };
      assert.deepEqual(await prepareExecutionContext(local, { workspaceRoot: cwd }), {
        ok: true, workspaceId: "local", workspaceRoot: cwd,
      });
      assert.equal((await prepareExecutionContext({ ...local, branch: "example" }, { workspaceRoot: cwd })).code, "git_not_found");
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("native: packaged Harness registers the PowerShell tool and starts the actual AppContainer plugin", async t => {
    const windowsSandboxPath = resolve(archive ? desktop : "dist", "sandbox-components/win32-x64/wxc-exec.exe");
    if (!archive && !process.env.CI && process.env.ACTSPACE_TEST_APPCONTAINER !== "1" &&
        !existsSync(join(dirname(windowsSandboxPath), "appcontainer.exe"))) return t.skip("AppContainer component not built");
    const { cwd, home } = await fixture(t);
    const workspaceRoot = join(cwd, "插件验证");
    await mkdir(workspaceRoot);
    const load = name => import(pathToFileURL(runtime.resolve("@actspace/" + name)).href);
    const { CordisContextClass } = await load("cordis-adapter");
    const { createNodeSandboxHostPort, SANDBOX_HOST_PORT_ID } = await load("sandbox");
    const { ToolRuntime, PROCESS_HOST_PORT_ID } = await load("tool-runtime");
    const pythonRoot = archive && join(desktop, "runtime/python");
    const hostPorts = archive && createRequire(cli)("@actspace/agent-host/node-ports");
    const harness = join(dirname(runtime.resolve("@actspace/runtime")), "default-harness");
    const ctx = new CordisContextClass();
    const tools = new ToolRuntime();
    ctx.provide("tools.runtime", tools);
    ctx.provide("actspace.host.session", { dataRoot: home });
    ctx.provide(PROCESS_HOST_PORT_ID, { workspaceRoot, tmpRoot: join(home, "tmp") });
    const sandboxHost = hostPorts
      ? hostPorts.createNodeSandboxHostServices({
        windowsSandboxPath, dataRoot: home, python: hostPorts.resolveNodeHostPython({ ACTSPACE_PYTHON_RUNTIME: pythonRoot }, undefined, home),
      })[SANDBOX_HOST_PORT_ID]
      : createNodeSandboxHostPort({ windowsSandboxPath, dataRoot: home });
    ctx.provide(SANDBOX_HOST_PORT_ID, sandboxHost);
    try {
      // Load the bundled files that a real session uses. Exercise this backend even on MXC hosts.
      for (const entry of ["sandbox", "sandbox-appcontainer", "plugins/pwsh-tools/plugin"]) {
        const { apply } = await import(pathToFileURL(join(harness, entry + ".js")).href);
        await ctx.plugin({ apply: inner => apply(inner) });
      }
      assert.equal((await ctx.get("sandbox").status("tool", "pwsh")).backend?.id, "appcontainer");
      const tool = tools.registry.capture("pwsh");
      const args = { command: "Write-Output '插件隔离成功'", intent: "verify the bundled operation" };
      const context = { workspaceRoot, mode: "default", hostCapabilities: ["process"] };
      const admittedResources = await tool.permission.extractResources(args, context);
      assert.equal(admittedResources[0]?.noSandbox, false);
      assert.equal((await tool.permission.evaluate(args, admittedResources, context)).kind, "ask");
      const result = await tool.executor.execute(args, {
        sessionId: "test", callId: "verify", workspaceRoot, signal: new AbortController().signal, admittedResources,
      });
      assert.equal(result.status, "completed", result.summary);
      assert.match(result.modelOutput[0].text, /插件隔离成功/);
      assert.equal(result.detail.find(item => item.label === "environment").value.sandboxed, true);
      if (pythonRoot) {
        await writeFile(join(workspaceRoot, "报告 测试.py"), [
          "from pathlib import Path",
          "import openpyxl, pypdf, sys",
          "print('staged=' + sys.executable)",
          "Path('报告.txt').write_text('隔离成功', encoding='utf-8')",
        ].join("\n"));
        const script = { command: "actspace-python '.\\报告 测试.py'", intent: "verify bundled Python under AppContainer" };
        const resources = await tool.permission.extractResources(script, context);
        assert.equal(resources[0]?.noSandbox, false);
        assert.equal((await tool.permission.evaluate(script, resources, context)).kind, "ask");
        const execution = await tool.executor.execute(script, {
          sessionId: "test", callId: "python", workspaceRoot, signal: new AbortController().signal, admittedResources: resources,
        });
        assert.equal(execution.status, "completed", execution.summary);
        assert.equal(execution.detail.find(item => item.label === "environment").value.sandboxed, true);
        assert.match(execution.modelOutput[0].text, /staged=.*actspace-appcontainer-.*python\.exe/i);
        assert.equal(await readFile(join(workspaceRoot, "报告.txt"), "utf8"), "隔离成功");
      }
    } finally { await ctx.fiber.dispose(); }
    assert.equal(tools.registry.listDefinitions().length, 0);
  });

  test("native: Windows PowerShell fallback and default approval match actual sandbox availability", async t => {
    const { cwd, home } = await fixture(t);
    const shell = await pwsh.discoverPowerShell("win32", { SystemRoot: process.env.SystemRoot });
    assert.match(shell?.version ?? "", /^5\.1\./);
    if (inboxOnly) assert.equal(selected.path, shell.path);
    const { permissionContract } = await import(pathToFileURL(join(pwshDir, "permission.js")).href);
    const { createSandboxService, createNodeSandboxHostPort } = await import(pathToFileURL(runtime.resolve("@actspace/sandbox")).href);
    const { createWindowsBackend } = await import(pathToFileURL(runtime.resolve("@actspace/sandbox-windows")).href);
    const { createAppContainerBackend } = await import(pathToFileURL(runtime.resolve("@actspace/sandbox-appcontainer")).href);
    const windowsSandboxPath = resolve(archive ? desktop : "dist", "sandbox-components/win32-x64/wxc-exec.exe");
    if (archive || process.env.CI) assert.ok(existsSync(windowsSandboxPath), "Missing Windows sandbox component");
    const host = { ...createNodeSandboxHostPort({ windowsSandboxPath, dataRoot: home }), homeDir: home };
    assert.equal(host.system.arch, process.arch);
    assert.ok(host.system.build > 0);
    t.diagnostic("Windows " + host.system.release + " " + host.system.arch);
    const sandbox = createSandboxService({ host });
    const policy = permissionContract(shell, sandbox);
    async function checkApproval(available) {
      const context = { workspaceRoot: cwd, mode: "default", hostCapabilities: ["process"] };
      const args = { command: "Get-Location", intent: "check the working directory" };
      const resources = await policy.extractResources(args, context);
      assert.equal(resources[0]?.noSandbox, !available);
      const decision = await policy.evaluate(args, resources, context);
      assert.equal(decision.kind, "ask");
      assert.equal(decision.reusable, false);
      assert.match(decision.reason, available ? /in the sandbox/ : /outside the sandbox/);
    }
    await checkApproval(false);
    const unregisterMxc = sandbox.register(createWindowsBackend(host));
    const mxc = await sandbox.status("tool");
    if (process.env.ACTSPACE_TEST_WINDOWS_SANDBOX === "1") {
      assert.equal(mxc.backend?.id, "windows", "Required MXC/PSEC isolation unavailable: " + mxc.reasons.join(" "));
    }
    const unregisterAppContainer = sandbox.register(createAppContainerBackend(host));
    const status = await sandbox.status("tool");
    t.diagnostic("Host interpreter " + selected?.version + ", testing " + shell.version + ", sandbox " +
      (status.available ? status.backend.id : status.reasons.join(" ")));
    await checkApproval(status.available);
    if (mxc.available) {
      assert.equal(status.backend?.id, "windows", "MXC must take precedence when fully supported");
      await checkWindowsIsolation(cwd, sandbox, shell, "windows");
    }
    // Exercise the fallback even when this machine also supports MXC.
    unregisterMxc();
    const fallback = await sandbox.status("tool");
    if (archive || process.env.ACTSPACE_TEST_APPCONTAINER === "1") {
      assert.equal(fallback.backend?.id, "appcontainer", "Required AppContainer unavailable: " + fallback.reasons.join(" "));
    }
    if (!mxc.available) assert.deepEqual(status.backend, fallback.backend);
    if (fallback.available) {
      await checkWindowsIsolation(cwd, sandbox, shell, "appcontainer");
      assert.equal((await sandbox.status("tool", "bash")).available, false);
      await checkApprovedExecution(cwd, home, sandbox, shell);
      if (hasSeven) await checkApprovedExecution(cwd, home, sandbox, selected);
    }
    unregisterAppContainer();
  });
}

if (win) {
  test("native: the Windows job preserves arguments and cancels the entire command tree", { timeout: 30_000 }, async t => {
    if (process.arch !== "x64") return t.skip("The Windows distribution targets x64");
    const helper = join(dirname(runtime.resolve("@actspace/sandbox/node-ports")), "actspace-job.exe");
    assert.ok(existsSync(helper), "Windows job supervisor missing");
    const metadata = JSON.parse(await readFile(join(dirname(helper), "actspace-job.json"), "utf8"));
    assert.equal(createHash("sha256").update(await readFile(helper)).digest("hex"), metadata.sha256);
    const { cwd, cliEnv } = await fixture(t, { systemPath: true });
    const sample = ["", "一 行 📦", "one\ntwo", 'a"b', "end with space \\", 'a\\"b'];
    const command = [
      "const { spawn } = require('node:child_process');",
      "const next = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {stdio: 'ignore', windowsHide: true});",
      "process.stdout.write(JSON.stringify({pid:process.pid,child:next.pid,argv:process.argv.slice(1)})+'\\n');",
    ].join("\n");
    let registered, released = 0;
    const child = spawnHostProcess({
      command: executable, args: ["-e", command, "--", ...sample], env: cliEnv, cwd,
      beforeStart: async pid => { registered = pid; return async () => { released++; }; },
    });
    let output = "";
    child.onOutput(chunk => { if (chunk.stream === "stdout") output += chunk.text; });
    try {
      for (let i = 0; i < 200 && !output.includes("\n"); i++) await delay(50);
      assert.equal(registered, child.pid);
      assert.ok(output.includes("\n"), "Child never reported its process tree");
    } finally {
      child.signalGroup("SIGTERM");
      await child.exited;
    }
    const result = JSON.parse(output.trim());
    assert.deepEqual(result.argv, sample);
    assert.equal(released, 1);
    await Promise.all([child.pid, result.pid, result.child].map(assertExited));
  });

  test("native: Windows exposes only PowerShell and binds one approval to one isolated command", async t => {
    const { cwd, home } = await fixture(t);
    const workspaceRoot = join(cwd, "PowerShell 工作区");
    const subdir = "中文 子目录";
    const target = join(workspaceRoot, subdir, "验收.txt");
    await mkdir(dirname(target), { recursive: true });
    const load = name => import(pathToFileURL(runtime.resolve("@actspace/" + name)).href);
    const { CordisContextClass } = await load("cordis-adapter");
    const { ContextTextRegistry } = await load("context-texts");
    const { createNodeSandboxHostPort, SANDBOX_HOST_PORT_ID } = await load("sandbox");
    const { ToolRuntime, PROCESS_HOST_PORT_ID } = await load("tool-runtime");
    const windowsSandboxPath = resolve(archive ? desktop : "dist", "sandbox-components/win32-x64/wxc-exec.exe");
    const harness = join(dirname(runtime.resolve("@actspace/runtime")), "default-harness");
    const ctx = new CordisContextClass();
    const tools = new ToolRuntime();
    ctx.provide("context.texts", new ContextTextRegistry());
    ctx.provide("tools.runtime", tools);
    ctx.provide("actspace.host.session", { dataRoot: home });
    ctx.provide(PROCESS_HOST_PORT_ID, { workspaceRoot, tmpRoot: join(home, "tmp") });
    ctx.provide(SANDBOX_HOST_PORT_ID, createNodeSandboxHostPort({ windowsSandboxPath, dataRoot: home }));
    try {
      for (const entry of ["sandbox", "sandbox-windows", "sandbox-appcontainer", "plugins/shell-tools/plugin", "plugins/pwsh-tools/plugin"]) {
        const { apply } = await import(pathToFileURL(join(harness, entry + ".js")).href);
        await ctx.plugin({ apply: inner => apply(inner) });
      }
      assert.deepEqual(tools.registry.listDefinitions().map(item => item.name), ["pwsh"]);
      assert.throws(() => tools.registry.capture("bash"), /not active/);
      const status = await ctx.get("sandbox").status("tool", "pwsh");
      t.diagnostic("PowerShell backend: " + (status.backend?.id ?? status.reasons.join(" ")));
      // Never let an isolation test turn into ordinary execution.
      if (!status.available && !archive && !process.env.CI && process.env.ACTSPACE_TEST_APPCONTAINER !== "1") {
        return t.skip("No Windows isolation component built for the local checkout");
      }
      assert.ok(status.available, status.reasons.join(" "));
      const requests = [], dispatches = [];
      async function invoke(decision, command = "Add-Content -LiteralPath './验收.txt' -Encoding utf8 -Value '中文校验'; Get-Content -LiteralPath './验收.txt' -Encoding utf8") {
        const callId = "call-" + (requests.length + 1);
        const [result] = await tools.executeBatch([{
          name: "pwsh", callId, sessionId: "qa", agentRunId: "run", turnId: "turn", stepId: "step",
          arguments: { command, cwd: subdir, intent: "PowerShell 文件验证" },
        }], {
          workspaceRoot, permissionMode: "default", hostCapabilities: new Set(["process"]),
          capabilitySet: { ids: ["process"], has: id => id === "process", get: () => ({}) },
          journal: {
            recordDispatch: async fact => dispatches.push(fact.callId), checkpointBeforeBody: async () => {},
            commitResult: async () => {}, recordPermission: async () => {},
          },
          approvalBroker: { requestApproval: async req => {
            requests.push(req);
            return { requestId: req.requestId, kind: decision, decidedAt: new Date().toISOString(),
              ...(decision === "deny" ? { code: "user-denied" } : {}) };
          } },
        });
        return result;
      }
      assert.equal((await invoke("deny")).status, "denied");
      assert.equal(existsSync(target), false);
      assert.deepEqual(dispatches, []);
      const result = await invoke("once");
      assert.equal(result.status, "completed", result.summary);
      assert.match(result.modelOutput[0].text, /中文校验/);
      assert.equal(result.detail.find(item => item.label === "environment").value.sandboxed, status.available);
      assert.equal((await invoke("deny")).status, "denied");
      assert.equal((await readFile(target, "utf8")).trim(), "中文校验");
      assert.deepEqual(dispatches, ["call-2"]);
      const failure = await invoke("once", "exit 17");
      assert.equal(failure.failure?.code, "PWSH_EXIT_NONZERO");
      assert.match(failure.summary, /exit 17/);
      assert.equal(requests.length, 4);
      for (const req of requests) {
        assert.equal(req.resources[0].noSandbox, !status.available);
        assert.deepEqual(req.supportedLifetimes, ["once"]);
        assert.ok(req.reasons.some(reason => reason.message.includes("in the sandbox")));
      }
    } finally { await ctx.fiber.dispose(); }
  });
}

const shells = win ? [
  ["PowerShell 7", hasSeven ? selected.path : undefined],
  ["Windows PowerShell 5.1", inbox],
] : [[mac ? "zsh" : "bash", shellPath(process.platform, process.env)]];
for (const [name, command] of shells) {
  test("native: output and cancellation under " + name, async t => {
    if (name === "PowerShell 7" && inboxOnly) return t.skip("PowerShell 7 is not installed. Testing Windows PowerShell 5.1.");
    assert.ok(command, name + " is required but the Host could not select it");
    const { cwd, env } = await fixture(t);
    const args = name.includes("PowerShell")
      ? ["-NoProfile", "-NonInteractive", "-Command", 'Write-Output "ready-$($PSVersionTable.PSVersion.Major)-$PID"; Start-Sleep -Seconds 30']
      : ["-c", 'echo "ready-sh-$$"; exec sleep 30'];
    const proc = spawnHostProcess({ command, args, cwd, env, beforeStart: async () => async () => {} });
    const start = performance.now();
    let output = "";
    try {
      proc.onOutput(chunk => { if (chunk.stream === "stdout") output += chunk.text; });
      for (let i = 0; i < 200 && !output.includes("\n"); i++) await delay(50);
      const expected = name === "PowerShell 7" ? "7" : name.startsWith("Windows") ? "5" : "sh";
      assert.match(output, new RegExp("^ready-" + expected + "-[0-9]+\\s*$"));
    } finally {
      proc.signalGroup("SIGKILL");
    }
    const result = await proc.exited;
    assert.ok(result.signal || result.exitCode !== 0, name + " ended normally despite cancellation");
    assert.ok(performance.now() - start < 20_000, name + " took too long to cancel");
    if (name.includes("PowerShell")) await assertExited(Number(output.trim().split("-").at(-1)));
    for (let i = 0; i < 50 && proc.groupAlive(); i++) await delay(100);
    assert.equal(proc.groupAlive(), false);
  });
}

if (archive || process.env.ACTSPACE_TEST_DESKTOP === "1") {
  test("native: an unusable data directory exits with a failure status", async t => {
    const { cwd, home, env } = await fixture(t, { systemPath: true });
    const notDirectory = join(home, "无法创建目录");
    await writeFile(notDirectory, "keep");
    const electron = archive ? executable : createRequire(join(desktop, "package.json"))("electron");
    const app = spawn(electron, archive ? [] : [desktop], {
      cwd, env: { ...env, ACTSPACE_HOME: notDirectory, ACTSPACE_VERIFY_DESKTOP: "1", ACTSPACE_LOG_STDERR: "1" },
      stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 60_000,
    });
    let stderr = "";
    app.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
    assert.deepEqual(await once(app, "close"), [1, null]);
    assert.match(stderr, /desktop bootstrap failed/);
    assert.equal(await readFile(notDirectory, "utf8"), "keep");
  });

  test("native: renderer mounts with preload and a ready Host, then quits cleanly", async t => {
    const { cwd, home, env } = await fixture(t, { systemPath: true });
    if (win) {
      // Exercise a fresh profile without a Documents folder. Electron may throw
      // on getPath("documents") even when home and userData are both usable.
      env.USERPROFILE = join(cwd, "空白 用户");
      env.APPDATA = join(env.USERPROFILE, "AppData", "Roaming");
      env.LOCALAPPDATA = join(env.USERPROFILE, "AppData", "Local");
      await mkdir(env.APPDATA, { recursive: true });
      await mkdir(env.LOCALAPPDATA, { recursive: true });
    }
    const electron = archive ? executable : createRequire(join(desktop, "package.json"))("electron");
    const app = spawn(electron, archive ? [] : [desktop], {
      cwd, env: { ...env, ACTSPACE_VERIFY_DESKTOP: "1" },
      stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 120_000,
    });
    let ipcFailure = false;
    app.stderr.setEncoding("utf8").on("data", text => {
      if (/HostDisconnectedError|Error occurred in handler for 'runtime-v2:/.test(text)) ipcFailure = true;
      process.stderr.write(text);
    });
    t.after(() => { if (app.exitCode === null && !app.signalCode) app.kill(); });
    const exited = once(app, "close");
    const [message] = await Promise.race([once(app, "message"), exited]);
    assert.equal(message?.kind, "desktop-ready", "Desktop exited before reporting a ready window");
    assert.equal(message.arch, process.arch);
    assert.deepEqual(await exited, [0, null]);
    assert.equal(ipcFailure, false, "Desktop renderer request failed during startup or shutdown");
    assert.equal(existsSync(join(home, "host-admin/.writer-lock")), false);
    assert.equal(existsSync(join(home, "host-launcher/.writer-lock")), false);
    await Promise.all([assertExited(message.renderer), assertExited(message.host)]);
  });

  // The budget counts bytes, which differ with line endings, so it is compared on Linux only
  // (scripts/check-startup-budget.mjs). Other platforms do not pay for this second launch.
  if (process.platform === "linux") {
    test("native: the desktop main process loads no more code before the composer is usable than the startup budget allows", async t => {
      const { cwd, env } = await fixture(t);
      const budget = JSON.parse(await readFile(resolve("scripts/startup-budget.json"), "utf8"));
      const measured = await measureDesktopMain({ app: desktop, command: archive ? executable : undefined, env, cwd });
      const { problems } = compareProcess(measured, budget.desktopMain, PROCESSES.desktopMain);
      assert.deepEqual(problems, [], "启动预算超了（修法见 scripts/check-startup-budget.mjs 开头）：\n" + problems.join("\n"));
    });
  }

  // The recorder attaches to a development build: a packaged app opens no inspector for its service.
  // What an exiting process does with an attached debugger is Electron's own behaviour, and plain Node
  // behaves differently, so these run against the real app on each platform.
  if (!archive) {
    test("native: the memory recorder records the local service next to the main process, and the app still quits while it is attached", async t => {
      const { cwd, env } = await fixture(t);
      const base = await consecutiveFreePorts(3);
      const out = join(cwd, "录制");
      // What `ACTSPACE_INSPECT_MAIN=<base> pnpm dev` passes on (scripts/run-electron-dev.mjs).
      const ports = { ...env, ACTSPACE_INSPECT_MAIN: String(base), ACTSPACE_INSPECT_SERVICE: String(base + 2) };
      let log = "";
      const recorder = spawn(process.execPath, [resolve("scripts/diagnostics/heap-monitor/monitor.mjs"), out], { cwd, env: ports, stdio: ["ignore", "pipe", "pipe"] });
      for (const stream of [recorder.stdout, recorder.stderr]) stream.setEncoding("utf8").on("data", text => { log += text; });
      const recorded = once(recorder, "close");
      const electron = createRequire(join(desktop, "package.json"))("electron");
      const app = spawn(electron, [`--inspect=127.0.0.1:${base}`, `--remote-debugging-port=${base + 1}`, "--remote-debugging-address=127.0.0.1", desktop], {
        cwd, env: { ...ports, ACTSPACE_VERIFY_DESKTOP: "1" }, stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 120_000,
      });
      app.stderr.setEncoding("utf8").on("data", text => { log += text; });
      t.after(() => { for (const child of [app, recorder]) if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL"); });
      const exited = once(app, "close");
      const [message] = await Promise.race([once(app, "message"), exited]);
      assert.equal(message?.kind, "desktop-ready", "Desktop exited before reporting a ready window\n" + log);
      // A process waits for an attached debugger to disconnect before it exits. A recorder that holds on
      // keeps the main process from ever exiting, or keeps the service from exiting until the desktop gives
      // up on it after 35 seconds and reports a failure. A clean quit is not instant either: on its way out
      // Chromium waits up to 10 seconds for its network process to exit, and on a busy macOS runner a clean
      // quit has taken 12.5 seconds. So this waits for most of those 35 seconds.
      const late = delay(30_000, "still running", { ref: false });
      assert.deepEqual(await Promise.race([exited, late]), [0, null], "The app did not quit while the recorder was attached\n" + log);
      assert.deepEqual(await Promise.race([recorded, late]), [0, null], "The recorder did not finish when the app quit\n" + log);
      const rows = (await readFile(join(out, "samples.jsonl"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
      const last = rows.findLast(row => row.service);
      assert.ok(last, "No sample has the service's memory\n" + log);
      assert.equal(last.service.pid, message.host);
      assert.ok(last.service.rss > 0 && last.service.heapUsed > 0 && last.serviceLagMs >= 0, JSON.stringify(last));
      // Both were about to exit when their last stretch of allocation samples was saved.
      for (const name of ["main", "service"]) {
        const profile = JSON.parse(await readFile(join(out, name + "-001.heapprofile"), "utf8"));
        assert.ok(profile.samples.length > 0, name + " has no allocation samples\n" + log);
      }
    });

    test("native: the memory recorder stops measuring a process once the process has begun to exit", async t => {
      const { cwd, env } = await fixture(t);
      const base = await consecutiveFreePorts(3);
      let log = "";
      const electron = createRequire(join(desktop, "package.json"))("electron");
      const app = spawn(electron, [`--inspect=127.0.0.1:${base}`, desktop], {
        cwd, env: { ...env, ACTSPACE_INSPECT_SERVICE: String(base + 2), ACTSPACE_VERIFY_DESKTOP: "1" }, stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 120_000,
      });
      app.stderr.setEncoding("utf8").on("data", text => { log += text; });
      t.after(() => { if (app.exitCode === null && !app.signalCode) app.kill("SIGKILL"); });
      const exited = once(app, "close");
      const ready = Promise.race([once(app, "message"), exited]);
      // An Electron process that has dropped its internal state still runs what an attached debugger sends,
      // and an interface that reads that state then crashes the process instead of answering. So the
      // recorder's question calls nothing once the process has begun to exit. Ask at the last moment there is.
      const asked = Promise.all([askWhileRunningAndAfterCleanup(base, MAIN_PROBE, exited), askWhileRunningAndAfterCleanup(base + 2, SERVICE_PROBE, exited)]);
      const [message] = await ready;
      assert.equal(message?.kind, "desktop-ready", "Desktop exited before reporting a ready window\n" + log);
      const [main, service] = await asked;
      assert.deepEqual(await Promise.race([exited, delay(30_000, "still running", { ref: false })]), [0, null], "The app did not quit cleanly\n" + log);
      for (const [name, answers] of [["main process", main], ["service", service]]) {
        const told = `${JSON.stringify(answers)}\n${log}`;
        assert.equal(typeof answers.running, "string", `The ${name} did not answer while it ran: ${told}`);
        assert.deepEqual(answers.afterCleanup?.result?.result, { type: "object", subtype: "null", value: null }, `The ${name} was measured after it had begun to exit: ${told}`);
      }
      assert.ok(JSON.parse(main.running).main.rss > 0 && JSON.parse(main.running).processes.length > 0, main.running);
      assert.ok(JSON.parse(service.running).pid === message.host && JSON.parse(service.running).rss > 0, service.running);
    });
  }
}

/**
 * Attaches a debugger to the Node process on `port` and evaluates `expression` there twice: while the process
 * runs (`running`, the value), and after the process has finished its cleanup (`afterCleanup`, the whole reply).
 * A process that was asked to announce its exit waits for the debugger to disconnect after its cleanup.
 * What did not come is `undefined`; `gone` settles when there is no longer a process to wait for.
 */
async function askWhileRunningAndAfterCleanup(port, expression, gone) {
  let target, waiting = true;
  void gone.then(() => { waiting = false; });
  while (!target && waiting) {
    target = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) }).then(response => response.json()).then(list => list[0], () => undefined);
    if (!target) await delay(50);
  }
  if (!target) return { trouble: "no debugger to attach to" };
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let open = true, nextId = 1;
  const closed = once(socket, "close").then(() => { open = false; });
  await Promise.race([once(socket, "open"), closed]);
  const message = wanted => new Promise(done => socket.addEventListener("message", function listen(event) {
    const data = JSON.parse(event.data);
    if (!wanted(data)) return;
    socket.removeEventListener("message", listen);
    done(data);
  }));
  const ask = () => {
    const id = nextId++;
    const answered = message(data => data.id === id);
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, includeCommandLineAPI: true, returnByValue: true } }));
    return Promise.race([answered, closed]);
  };
  // The debugger is reachable before the app has set up its modules: until then `require("electron")` throws.
  let running, trouble;
  while (open && running === undefined) {
    const reply = await ask();
    if (typeof reply?.result?.result?.value === "string") running = reply.result.result.value;
    else { trouble ??= reply; await delay(50); }
  }
  const exiting = message(data => data.method === "NodeRuntime.waitingForDisconnect");
  if (open) socket.send(JSON.stringify({ id: nextId++, method: "NodeRuntime.notifyWhenWaitingForDisconnect", params: { enabled: true } }));
  await Promise.race([exiting, closed]);
  const afterCleanup = open ? await ask() : undefined;
  socket.close();
  return { running, afterCleanup, trouble };
}

async function consecutiveFreePorts(count) {
  const free = port => new Promise(done => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });
  for (let base = 20_000 + Math.floor(Math.random() * 20_000); ; base += count) {
    if ((await Promise.all(Array.from({ length: count }, (_, index) => free(base + index)))).every(Boolean)) return base;
  }
}
