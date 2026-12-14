// Run after pnpm build. ACTSPACE_TEST_APP points to the extracted archive root
// in release.yml. Its Host must run under its own Electron, outside the checkout.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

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

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "ActSpace 原生 "));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const home = join(cwd, "数据 目录");
  const env = { ...process.env, HOME: cwd, ACTSPACE_HOME: home, ACTSPACE_DESKTOP_DATA_DIR: join(cwd, "桌面") };
  for (const name of ["NODE_OPTIONS", "NODE_PATH", "ACTSPACE_DEV_APP_ID", "VITE_DEV_SERVER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[name];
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

test("native: desktop Host reports ready and releases ownership on disconnect", async t => {
  const { cwd, home, cliEnv } = await fixture(t);
  const child = spawn(executable, [cli, "host", "serve", "--desktop", "--mock", "--config", join(home, "host.json")], {
    cwd, env: cliEnv, stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 90_000, windowsHide: true,
  });
  const exit = once(child, "exit");
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
  const ready = once(child, "message");
  child.send({ kind: "start", token: randomUUID() });
  const [message] = await Promise.race([ready, exit]);
  assert.equal(message?.kind, "listening");
  assert.equal(message.state, "ready");
  assert.equal(message.owner.pid, child.pid);
  child.disconnect();
  assert.deepEqual(await exit, [0, null]);
  assert.equal(existsSync(join(home, "host-admin/.writer-lock")), false);
});

if (archive && win) {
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

if (win) {
  test("native: Windows PowerShell fallback and default approval match actual sandbox availability", async t => {
    const { cwd, home } = await fixture(t);
    const shell = await pwsh.discoverPowerShell("win32", { SystemRoot: process.env.SystemRoot });
    assert.match(shell?.version ?? "", /^5\.1\./);
    if (inboxOnly) assert.equal(selected.path, shell.path);
    const { permissionContract } = await import(pathToFileURL(join(pwshDir, "permission.js")).href);
    const { createSandboxService, createNodeSandboxHostPort } = await import(pathToFileURL(runtime.resolve("@actspace/sandbox")).href);
    const { createWindowsBackend } = await import(pathToFileURL(runtime.resolve("@actspace/sandbox-windows")).href);
    const windowsSandboxPath = resolve(archive ? desktop : "dist", "sandbox-components/win32-x64/wxc-exec.exe");
    if (archive || process.env.CI) assert.ok(existsSync(windowsSandboxPath), "Missing Windows sandbox component");
    const host = createNodeSandboxHostPort({ windowsSandboxPath, dataRoot: home });
    const sandbox = createSandboxService({ host });
    const unregister = sandbox.register(createWindowsBackend(host));
    t.after(unregister);
    const status = await sandbox.status("tool");
    t.diagnostic("Host interpreter " + selected?.version + ", testing " + shell.version + ", sandbox " +
      (status.available ? status.backend.id : status.reasons.join(" ")));
    if (process.env.ACTSPACE_TEST_WINDOWS_SANDBOX === "1") assert.equal(status.available, true, status.reasons.join(" "));
    const policy = permissionContract(shell, sandbox);
    const context = { workspaceRoot: cwd, mode: "default", hostCapabilities: ["process"] };
    const args = { command: "Get-Location", intent: "check the working directory" };
    const resources = await policy.extractResources(args, context);
    assert.equal(resources[0]?.noSandbox, !status.available);
    const decision = await policy.evaluate(args, resources, context);
    assert.equal(decision.kind, "ask");
    assert.equal(decision.reusable, false);
    assert.match(decision.reason, status.available ? /in the sandbox/ : /outside the sandbox/);
  });
}

const bash = shellPath(process.platform, process.env);
const shells = win ? [
  ["PowerShell 7", hasSeven ? selected.path : undefined],
  ["Windows PowerShell 5.1", inbox],
] : [[mac ? "zsh" : "bash", bash]];
if (win && bash) shells.push(["Git Bash", bash]);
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
  test("native: renderer mounts with preload and a ready Host, then quits cleanly", async t => {
    const { cwd, home, env } = await fixture(t);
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
}
