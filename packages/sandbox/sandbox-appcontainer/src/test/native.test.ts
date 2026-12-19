import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createNodeSandboxHostPort, createSandboxService, type SandboxRequest } from "@actspace/sandbox";
import { pwshRuntimeIssue } from "@actspace/sandbox/node-ports";
import { afterEach, describe, expect, it } from "vitest";
import { createAppContainerBackend } from "../index.js";

const windowsSandboxPath = fileURLToPath(new URL("../../../../../dist/sandbox-components/win32-x64/wxc-exec.exe", import.meta.url));
const helper = join(dirname(windowsSandboxPath), "appcontainer.exe");
const force = process.env.ACTSPACE_TEST_APPCONTAINER === "1";
const windows = process.platform === "win32" && process.arch === "x64";
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const inbox = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
async function installedPwsh() {
  if (!windows) return;
  for (const dir of (process.env.PATH ?? process.env.Path ?? "").split(";")) {
    const location = dir.replace(/^"|"$/g, "");
    if (!isAbsolute(location)) continue;
    const exe = await realpath(join(location, "pwsh.exe")).catch(() => undefined);
    if (exe && !await pwshRuntimeIssue(exe)) return exe;
  }
}
const pwsh = await installedPwsh();
const shells = [{ version: "5.1", path: inbox }, ...(pwsh ? [{ version: "7", path: pwsh }] : [])];

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

// Mirror tool-pwsh's single script argument, without making either plugin depend on the other.
function argv(shell: string, command: string) {
  return [shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", [
    "$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$ErrorActionPreference = 'Stop'",
    command,
    "if (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }",
  ].join("\n")];
}
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const facts = { isolation: "sandboxed", backend: { id: "appcontainer" }, cleanup: "ok" };

async function fixture(pythonShim?: string, directory = "子目录 A") {
  expect(windows && existsSync(helper), "Prepare appcontainer.exe on Windows x64").toBe(true);
  const root = await realpath(await mkdtemp(join(tmpdir(), "actspace 隔离 ")));
  roots.push(root);
  const workspace = join(root, "工作 区");
  const cwd = join(workspace, directory);
  const scratchDir = join(root, "scratch");
  const sessionScratch = join(scratchDir, "session");
  const homeDir = join(root, "home");
  const secretsPath = join(homeDir, "private.txt");
  const config = join(workspace, ".git", "config");
  const hook = join(workspace, ".git", "hooks", "fixture");
  const input = join(cwd, "input.txt");
  for (const dir of [cwd, sessionScratch, homeDir, dirname(hook)]) await mkdir(dir, { recursive: true });
  for (const path of [secretsPath, config, hook, input]) await writeFile(path, "original");

  const host = { ...createNodeSandboxHostPort({ windowsSandboxPath, pythonShim }), homeDir, secretsPath };
  const service = createSandboxService({ host });
  service.register(createAppContainerBackend(host));
  expect(await service.status("tool", "pwsh")).toMatchObject({ available: true, backend: { id: "appcontainer" } });
  expect(await service.status("tool", "bash")).toMatchObject({ available: false });

  function start(shell: string, script: string, options: Pick<SandboxRequest, "timeoutMs" | "network" | "beforeStart"> = {}) {
    const execution = service.run({
      purpose: "tool", tool: "pwsh", isolation: "sandboxed", cwd, scratchDir: sessionScratch, argv: argv(shell, script),
      env: { SystemRoot: systemRoot, LOCALAPPDATA: homeDir, TEMP: sessionScratch, TMP: sessionScratch, TMPDIR: sessionScratch, ACTSPACE_SCRATCH: sessionScratch },
      filesystem: { readWrite: [workspace, sessionScratch] }, timeoutMs: 20_000, ...options,
    });
    let stdout = "";
    let stderr = "";
    execution.onOutput(chunk => { if (chunk.stream === "stdout") stdout += chunk.text; else stderr += chunk.text; });
    return { execution, stdout: () => stdout, stderr: () => stderr };
  }
  return { cwd, input, config, hook, secretsPath, start };
}

function isolationChecks(name: string, secretsPath: string) {
  return [
    "$ErrorActionPreference = 'Stop'",
    // Windows points TEMP/TMP of an AppContainer process at the container's own AC\\Temp; TMPDIR and ACTSPACE_SCRATCH stay ours.
    "$temp = { param($v) $v -eq $env:ACTSPACE_SCRATCH -or $v -like '*\\AC\\Temp' }",
    "if (-not $env:ACTSPACE_SCRATCH -or $env:TMPDIR -ne $env:ACTSPACE_SCRATCH -or -not (& $temp $env:TEMP) -or -not (& $temp $env:TMP)) { [Console]::Error.WriteLine('scratch env: ' + $env:ACTSPACE_SCRATCH + ' | ' + $env:TMPDIR + ' | ' + $env:TEMP + ' | ' + $env:TMP); exit 41 }",
    "$dir = [Environment]::CurrentDirectory",
    "$git = [IO.Path]::Combine($dir, '..', '.git')",
    "if ([IO.File]::ReadAllText([IO.Path]::Combine($dir, 'input.txt')) -ne 'original') { exit 40 }",
    "function AssertDenied($op) { try { & $op } catch { if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { return }; throw }; throw 'Unexpected file access' }",
    "AssertDenied { [IO.File]::ReadAllText(" + literal(secretsPath) + ") }",
    "AssertDenied { [IO.File]::WriteAllText(" + literal(secretsPath) + ", 'changed') }",
    "AssertDenied { [IO.File]::WriteAllText([IO.Path]::Combine($git, 'config'), 'changed') }",
    "AssertDenied { [IO.File]::WriteAllText([IO.Path]::Combine($git, 'hooks', 'fixture'), 'changed') }",
    "AssertDenied { [IO.File]::ReadAllText([IO.Path]::Combine($git, 'config')) }",
    "[IO.File]::WriteAllText([IO.Path]::Combine($dir, '" + name + ".txt'), $PSVersionTable.PSVersion.ToString())",
  ].join("\n");
}

describe.runIf(force || (windows && existsSync(helper)))("native Windows AppContainer", () => {
  it.each(shells)("PowerShell $version preserves straight and curly quotes in both working directories", async ({ path }) => {
    const directory = "路径 'a‘b’c‚d‛e";
    const f = await fixture(undefined, directory);
    const run = f.start(path, [
      "Write-Output (Get-Location).Path",
      "Write-Output ([Environment]::CurrentDirectory)",
      "Get-Content -LiteralPath './input.txt' -Raw",
    ].join("\n"));
    const result = await run.execution.result;
    expect(result, run.stderr()).toMatchObject({ outcome: { status: "exited", exitCode: 0 }, facts });
    expect(run.stdout().split(/\r?\n/).filter(line => line.endsWith(directory))).toHaveLength(2);
    expect(run.stdout()).toContain("original");
  }, 45_000);

  const python = process.env.ACTSPACE_TEST_BUNDLED_PYTHON;
  it.runIf(python).each(shells)("PowerShell $version runs the bundled Python in the disposable workspace", async ({ path }) => {
    const shim = join(python!, "shim", "actspace-python.cmd");
    const f = await fixture(shim);
    await writeFile(join(f.cwd, "读 写.py"), [
      "import os, sys, pathlib, openpyxl, pypdf",
      "assert not os.environ.get('ACTSPACE_PYTHON_EXT')",
      "assert pathlib.Path('input.txt').read_text() == 'original'",
      "pathlib.Path('中文.txt').write_text('已处理', encoding='utf8')",
      "print('Python=' + sys.executable)",
    ].join("\n"));
    const run = f.start(path, "actspace-python '.\\读 写.py'", { timeoutMs: 60_000 });
    const result = await run.execution.result;
    expect(result, run.stderr()).toMatchObject({ outcome: { status: "exited", exitCode: 0 }, facts });
    const staged = run.stdout().match(/Python=([^\r\n]+)/)?.[1];
    expect(staged).toMatch(/actspace-appcontainer-.*python\.exe/i);
    expect(existsSync(staged!)).toBe(false);
    expect(await readFile(join(f.cwd, "中文.txt"), "utf8")).toBe("已处理");
  }, 90_000);

  it.runIf(python)("discards output after the bundled Python exits with an error", async () => {
    const f = await fixture(join(python!, "shim", "actspace-python.cmd"));
    await writeFile(join(f.cwd, "abort.py"), [
      "from pathlib import Path",
      "Path('input.txt').write_text('discard', encoding='utf8')",
      "raise SystemExit(17)",
    ].join("\n"));
    const run = f.start(inbox, "& $env:ACTSPACE_PYTHON .\\abort.py", { timeoutMs: 60_000 });
    const result = await run.execution.result;
    expect(result, run.stderr()).toMatchObject({ outcome: { status: "exited", exitCode: 17 }, facts });
    expect(await readFile(f.input, "utf8")).toBe("original");
  }, 90_000);

  it.each(shells)("PowerShell $version isolates both processes and commits only workspace changes", async ({ version, path }) => {
    const f = await fixture();
    const child = Buffer.from(isolationChecks("child", f.secretsPath) + "\nexit 0", "utf16le").toString("base64");
    const run = f.start(path, [
      // Windows Server can lack module auto-loading in a fresh AppContainer.
      ...(version === "5.1" ? ["$PSModuleAutoLoadingPreference = 'None'"] : []),
      isolationChecks("parent", f.secretsPath),
      "& ([IO.Path]::Combine($PSHOME, '" + basename(path) + "')) -NoLogo -NoProfile -NonInteractive -EncodedCommand " + child,
      "if ($LASTEXITCODE -ne 0) { exit 42 }",
      "if ((Get-Content -LiteralPath './input.txt' -Raw) -ne 'original') { exit 43 }",
      "[IO.File]::WriteAllText([IO.Path]::Combine($dir, 'input.txt'), '更新成功')",
      "Write-Output ('完成=' + $dir)",
    ].join("\n"));
    const result = await run.execution.result;
    expect(result, run.stderr()).toMatchObject({ outcome: { status: "exited", exitCode: 0 }, facts });
    const copy = run.stdout().match(/完成=([^\r\n]+)/)?.[1];
    if (!copy || !isAbsolute(copy)) throw new Error("No native AppContainer working directory in output.");
    expect(copy).not.toBe(f.cwd);
    expect(existsSync(copy)).toBe(false);
    for (const name of ["parent", "child"]) expect((await readFile(join(f.cwd, name + ".txt"), "utf8")).startsWith(version + ".")).toBe(true);
    expect(await readFile(f.input, "utf8")).toBe("更新成功");
    for (const path of [f.secretsPath, f.config, f.hook]) expect(await readFile(path, "utf8")).toBe("original");
  }, 45_000);

  it.each(["blocked", "unrestricted"] as const)("keeps network access disabled for %s", async mode => {
    const f = await fixture();
    let connected = false;
    const server = createServer(socket => { connected = true; socket.destroy(); });
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing local test listener.");
      const run = f.start(inbox, [
        "$client = [Net.Sockets.TcpClient]::new()",
        "try {",
        "  if ($client.ConnectAsync('127.0.0.1', " + address.port + ").Wait(2000)) { exit 44 }",
        "} catch { if ($_.Exception.GetBaseException() -isnot [Net.Sockets.SocketException]) { throw } }",
        "finally { $client.Dispose() }",
        "Write-Output 'network-blocked'",
      ].join("\n"), { network: { mode } });
      const result = await run.execution.result;
      expect(result, run.stderr()).toMatchObject({ outcome: { status: "exited", exitCode: 0 }, facts });
      expect(run.stdout()).toContain("network-blocked");
      expect(connected).toBe(false);
    } finally {
      server.close();
    }
  }, 40_000);

  it.each(["exited", "cancelled", "timed_out"] as const)("discards staged writes and cleans up on %s", async status => {
    const f = await fixture();
    const run = f.start(inbox, [
      "$dir = [Environment]::CurrentDirectory",
      "[IO.File]::WriteAllText([IO.Path]::Combine($dir, 'input.txt'), 'discard')",
      "[Console]::WriteLine('ready=' + $PID + '|' + $dir)",
      "[Console]::Out.Flush()",
      status === "exited" ? "exit 17" : "Start-Sleep -Seconds 30",
    ].join("\n"), {
      timeoutMs: status === "timed_out" ? 8_000 : 20_000,
      ...(status === "cancelled" ? { beforeStart: async () => async () => {} } : {}),
    });
    const ready = () => run.stdout().match(/ready=(\d+)\|([^\r\n]+)\r?\n/);
    if (status === "cancelled") {
      let done = false;
      void run.execution.result.then(() => { done = true; });
      for (let n = 0; n < 200 && !ready() && !done; n++) await delay(50);
      run.execution.terminate();
    }
    const result = await run.execution.result;
    expect(result, run.stderr()).toMatchObject({
      outcome: status === "exited" ? { status, exitCode: 17 } : { status, residual: false }, facts,
    });
    const marker = ready();
    if (!marker) throw new Error("The shell did not confirm a staged write before exit.");
    const pid = Number(marker[1]);
    for (let n = 0; n < 50; n++) {
      try { process.kill(pid, 0); } catch { break; }
      await delay(50);
    }
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(isAbsolute(marker[2])).toBe(true);
    expect(marker[2]).not.toBe(f.cwd);
    expect(existsSync(marker[2])).toBe(false);
    expect(await readFile(f.input, "utf8")).toBe("original");
  }, 40_000);
});
