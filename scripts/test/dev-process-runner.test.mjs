import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { signalProcessTree, startManagedCommand } from "../dev-process-runner.mjs";

const testRoot = resolve(fileURLToPath(new URL(".", import.meta.url)));

test("desktop dev startup does not call retired native preparation", async () => {
  const source = await readFile(resolve(testRoot, "..", "desktop-dev.mjs"), "utf8");
  assert.doesNotMatch(source, /native:prepare/);
});

test("signaling a process group that no longer exists is a no-op", { skip: process.platform === "win32" }, () => {
  assert.equal(signalProcessTree(2_000_000_000, "SIGTERM"), false);
});

for (const buildFails of [false, true]) {
  test(`desktop dev ${buildFails ? "stops on failed initial Electron build" : "rebuilds stale Electron artifacts before launching watchers"}`, { timeout: 15_000 }, async () => {
    const root = await mkdtemp(resolve(tmpdir(), "actspace-dev-barrier-"));
    try {
      await writeFile(resolve(root, "artifact"), "stale");
      await writeFile(resolve(root, "pnpm"), `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.ACTSPACE_TEST_ROOT;
const args = process.argv.slice(2);
if (args.includes("build:electron")) {
  fs.appendFileSync(path.join(root, "events"), "build-start\\n");
  setTimeout(() => {
    if (process.env.ACTSPACE_TEST_BUILD_FAILS === "true") process.exit(23);
    fs.writeFileSync(path.join(root, "artifact"), "fresh");
    fs.appendFileSync(path.join(root, "events"), "build-done\\n");
  }, 100);
} else if (args.includes("concurrently")) {
  // The watchers stopped by -k do not exit successfully on Windows.
  if (args[args.indexOf("--success") + 1] !== "command-dev:electron:run") process.exit(92);
  fs.appendFileSync(path.join(root, "events"), "launch\\n");
  process.exit(fs.readFileSync(path.join(root, "artifact"), "utf8") === "fresh" ? 0 : 91);
}
`);
      // Exercise the real runner with an isolated tree, including the Windows JS pnpm entry.
      const scripts = resolve(root, "scripts");
      await mkdir(scripts);
      await mkdir(resolve(root, "apps/desktop"), { recursive: true });
      await mkdir(resolve(root, "logs"));
      const expired = resolve(root, "logs/dev-20200101-120000.log");
      const mainLog = resolve(root, "logs/desktop-v2.log");
      for (const file of [expired, mainLog]) {
        await writeFile(file, "old diagnostic");
        await utimes(file, 1_600_000_000, 1_600_000_000);
      }
      for (const name of ["desktop-dev.mjs", "dev-process-runner.mjs"]) {
        await copyFile(resolve(testRoot, "..", name), resolve(scripts, name));
      }
      await writeFile(resolve(scripts, "package-browser-components.mjs"), "process.exit(0);");
      await writeFile(resolve(root, "node"), `#!${process.execPath}\nprocess.exit(0);\n`);
      await Promise.all(["pnpm", "node"].map((name) => chmod(resolve(root, name), 0o755)));
      const cli = spawn(process.execPath, [resolve(scripts, "desktop-dev.mjs"), "--log"], {
        env: { ...process.env, npm_execpath: resolve(root, "pnpm"), PATH: [root, process.env.PATH].join(delimiter), ACTSPACE_TEST_ROOT: root, ACTSPACE_TEST_BUILD_FAILS: String(buildFails) },
        stdio: "ignore",
      });
      const [code] = await new Promise((resolveExit) => cli.once("exit", (...result) => resolveExit(result)));
      assert.equal(code, buildFails ? 23 : 0);
      assert.match(await readFile(resolve(root, "logs/latest-dev.log"), "utf8"), /actspace dev log/);
      await assert.rejects(readFile(expired), { code: "ENOENT" });
      assert.equal(await readFile(mainLog, "utf8"), "old diagnostic");
      assert.equal(await readFile(resolve(root, "events"), "utf8"), buildFails ? "build-start\n" : "build-start\nbuild-done\nlaunch\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

async function waitUntil(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
  assert.fail("condition was not met before timeout");
}

test("stopping a managed command terminates its descendants", { timeout: 12_000 }, async () => {
  let output = "";
  const managed = startManagedCommand({
    command: process.execPath,
    args: [resolve(testRoot, "fixtures", "dev-process-tree.mjs")],
    cwd: testRoot,
    captureOutput: true,
    onStdout: (chunk) => { output += chunk.toString(); },
  });

  while (!output.includes("\n")) await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  const { childPid, grandchildPid } = JSON.parse(output.trim());
  assert.equal(isAlive(childPid), true);
  assert.equal(isAlive(grandchildPid), true);

  managed.signal(process.platform === "win32" ? "SIGKILL" : "SIGINT");
  await managed.completed;
  await waitUntil(() => !isAlive(childPid) && !isAlive(grandchildPid));
});

test("Windows dev:stop asks this checkout to stop its own command tree and ignores old requests", {
  skip: process.platform !== "win32", timeout: 25_000,
}, async () => {
  const root = await mkdtemp(resolve(tmpdir(), "dev 停止 "));
  const scripts = resolve(root, "scripts");
  const marker = resolve(root, "processes.json");
  const launcher = resolve(scripts, "desktop-dev.mjs");
  const exit = child => new Promise(done => child.once("exit", done));
  let cli;
  try {
    const manifest = JSON.parse(await readFile(resolve(testRoot, "../../package.json"), "utf8"));
    assert.equal(manifest.scripts["dev:stop"], "node scripts/desktop-dev.mjs --stop");
    await mkdir(scripts);
    for (const file of ["desktop-dev.mjs", "dev-process-runner.mjs"]) {
      await copyFile(resolve(testRoot, "..", file), resolve(scripts, file));
    }
    const stop = () => exit(spawn(process.execPath, [launcher, "--stop"], { cwd: root, stdio: "ignore" }));
    assert.equal(await stop(), 0);
    const fake = resolve(root, "pnpm.cjs");
    await writeFile(fake, `
      const grandchild = require("node:child_process").spawn(process.execPath,
        ["-e", "setTimeout(() => {}, 18000)"], { stdio: "ignore", windowsHide: true });
      require("node:fs").writeFileSync("processes.json", JSON.stringify([process.pid, grandchild.pid]));
    `);
    cli = spawn(process.execPath, [launcher], {
      cwd: root, env: { ...process.env, npm_execpath: fake }, stdio: "ignore",
    });
    const done = exit(cli);
    let pids;
    await waitUntil(async () => {
      try { pids = JSON.parse(await readFile(marker, "utf8")); return true; } catch { return false; }
    }, 8_000);
    assert.ok(pids.every(isAlive));
    assert.equal(await stop(), 0);
    assert.equal(await done, 143);
    await waitUntil(() => !pids.some(isAlive));
  } finally {
    if (cli?.pid && cli.exitCode === null) signalProcessTree(cli.pid, "SIGKILL");
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("desktop dev CLI forwards SIGINT and exits with the conventional code", { skip: process.platform === "win32" }, async () => {
  const temporaryRoot = await mkdtemp(resolve(tmpdir(), "actspace-dev-runner-"));
  const fakePnpm = resolve(temporaryRoot, "pnpm");
  const markerPath = resolve(temporaryRoot, "processes.json");
  await writeFile(fakePnpm, `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(process.env.ACTSPACE_TEST_MARKER, JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }));
setInterval(() => {}, 1000);
`);
  await chmod(fakePnpm, 0o755);

  try {
    const cli = spawn(process.execPath, [resolve(testRoot, "..", "desktop-dev.mjs")], {
      cwd: resolve(testRoot, "..", ".."),
      env: {
        ...process.env,
        ACTSPACE_TEST_MARKER: markerPath,
        PATH: `${temporaryRoot}:${process.env.PATH ?? ""}`,
      },
      stdio: "ignore",
    });

    await waitUntil(async () => {
      try {
        await readFile(markerPath, "utf8");
        return true;
      } catch {
        return false;
      }
    });
    const { childPid, grandchildPid } = JSON.parse(await readFile(markerPath, "utf8"));
    process.kill(cli.pid, "SIGINT");
    const [code, signal] = await new Promise((resolveExit) => cli.once("exit", (...result) => resolveExit(result)));

    assert.equal(signal, null);
    assert.equal(code, 130);
    await waitUntil(() => !isAlive(childPid) && !isAlive(grandchildPid));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("desktop dev CLI cleans up descendants when a managed phase exits with an error", { skip: process.platform === "win32" }, async () => {
  const temporaryRoot = await mkdtemp(resolve(tmpdir(), "actspace-dev-failure-"));
  const fakePnpm = resolve(temporaryRoot, "pnpm");
  const markerPath = resolve(temporaryRoot, "processes.json");
  await writeFile(fakePnpm, `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(process.env.ACTSPACE_TEST_MARKER, JSON.stringify({ grandchildPid: grandchild.pid }));
process.exit(1);
`);
  await chmod(fakePnpm, 0o755);

  try {
    const cli = spawn(process.execPath, [resolve(testRoot, "..", "desktop-dev.mjs")], {
      cwd: resolve(testRoot, "..", ".."),
      env: {
        ...process.env,
        ACTSPACE_TEST_MARKER: markerPath,
        PATH: `${temporaryRoot}:${process.env.PATH ?? ""}`,
      },
      stdio: "ignore",
    });
    const [code] = await new Promise((resolveExit) => cli.once("exit", (...result) => resolveExit(result)));
    const { grandchildPid } = JSON.parse(await readFile(markerPath, "utf8"));

    assert.equal(code, 1);
    await waitUntil(() => !isAlive(grandchildPid));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("pnpm dev returns after Ctrl+C and does not leave descendants", {
  skip: process.platform === "win32" || !process.env.npm_execpath,
}, async () => {
  const temporaryRoot = await mkdtemp(resolve(tmpdir(), "actspace-pnpm-dev-"));
  const fakePnpm = resolve(temporaryRoot, "pnpm");
  const markerPath = resolve(temporaryRoot, "processes.json");
  await writeFile(fakePnpm, `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(process.env.ACTSPACE_TEST_MARKER, JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }));
setInterval(() => {}, 1000);
`);
  await chmod(fakePnpm, 0o755);

  try {
    const pnpmDev = spawn(process.execPath, [process.env.npm_execpath, "dev"], {
      cwd: resolve(testRoot, "..", ".."),
      detached: true,
      env: {
        ...process.env,
        ACTSPACE_TEST_MARKER: markerPath,
        PATH: `${temporaryRoot}:${process.env.PATH ?? ""}`,
      },
      stdio: "ignore",
    });

    await waitUntil(async () => {
      try {
        await readFile(markerPath, "utf8");
        return true;
      } catch {
        return false;
      }
    });
    const { childPid, grandchildPid } = JSON.parse(await readFile(markerPath, "utf8"));
    process.kill(-pnpmDev.pid, "SIGINT");
    await new Promise((resolveExit) => pnpmDev.once("exit", resolveExit));
    await waitUntil(() => !isAlive(childPid) && !isAlive(grandchildPid));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
