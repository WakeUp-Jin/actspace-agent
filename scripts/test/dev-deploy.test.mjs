import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

function fixture(fn) {
  const root = mkdtempSync(join(tmpdir(), "actspace-deploy-"));
  try {
    // Isolate archives and the build from real builds: pnpm is a recording mock too.
    for (const dir of ["scripts", "dist/agent-cli-release"]) mkdirSync(join(root, dir), { recursive: true });
    cpSync(resolve("scripts/dev-deploy.mjs"), join(root, "scripts/dev-deploy.mjs"));
    for (const name of ["agent-cli-1.2.3.tgz", "agent-cli-linux-x64-1.2.3.tgz", "agent-cli-linux-arm64-1.2.3.tgz"]) writeFileSync(join(root, "dist/agent-cli-release", name), "fixture");
    const trace = join(root, "trace");
    // A PATH mock with a shebang cannot shadow the native Windows clients.
    // This test child always records the call and never starts another process.
    const mock = join(root, "record-command.cjs");
    writeFileSync(mock, `
const fs = require('node:fs');
require('node:child_process').spawnSync = (command, argv) => {
  const pnpm = command === process.execPath && argv[0] === process.env.npm_execpath;
  const name = pnpm ? 'pnpm' : command;
  const args = pnpm ? argv.slice(1) : argv;
  if (!['ssh', 'scp', 'pnpm'].includes(name)) throw new Error('Unexpected command ' + name);
  if (process.platform === 'win32' && name === 'pnpm' && !pnpm) throw new Error('Cannot launch a cmd shim directly');
  fs.appendFileSync(process.env.TRACE, JSON.stringify({name,args})+'\\n');
  const failed = process.env.FAIL_STEP && args.join(' ').includes(process.env.FAIL_STEP);
  const stdout = args[0] === '-G' && !process.env.NO_HOSTNAME ? 'hostname ' + (process.env.HOSTNAME_VALUE ?? '192.0.2.10') + '\\n' : '';
  return {status: failed ? 9 : 0, stdout};
};
require('node:module').syncBuiltinESMExports();
`);
    const run = (args, extra = {}) => spawnSync(process.execPath, ["--require", mock, join(root, "scripts/dev-deploy.mjs"), ...args], {
      encoding: "utf8", cwd: root, env: { ...process.env, npm_execpath: join(root, "fake pnpm.cjs"), TRACE: trace, ...extra },
    });
    const calls = () => readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
    fn({ run, calls });
  } finally { rmSync(root, { recursive: true, force: true }); }
}
test("agent builds, uploads matching archives and installs locally in order", () => fixture(({ run, calls }) => {
  assert.equal(run(["agent", "EV2"]).status, 0);
  const rows = calls();
  assert.deepEqual(rows.map(row => row.name), ["pnpm", "ssh", "ssh", "scp", "ssh"]);
  assert.deepEqual(rows[0].args, ["release:agent-cli"]);
  assert.deepEqual(rows[1].args, ["-G", "EV2"]);
  assert.deepEqual(rows[2].args, ["EV2", "rm -rf ~/actspace-dev && mkdir -p ~/actspace-dev"]);
  assert.deepEqual(rows[3].args, ["dist/agent-cli-release/agent-cli-1.2.3.tgz", "dist/agent-cli-release/agent-cli-linux-arm64-1.2.3.tgz", "dist/agent-cli-release/agent-cli-linux-x64-1.2.3.tgz", "scripts/agent-cli/install.sh", "EV2:actspace-dev/"]);
  assert.deepEqual(rows[4].args, ["EV2", "ACTSPACE_PACKAGE_DIR=~/actspace-dev ACTSPACE_PAIR_ADDRESS=192.0.2.10 ACTSPACE_SSH_ALIAS=EV2 sh ~/actspace-dev/install.sh"]);
}));
test("agent without a HostName fails before uploading", () => fixture(({ run, calls }) => {
  const result = run(["agent", "EV2", "--skip-build"], { NO_HOSTNAME: "1" });
  assert.equal(result.status, 1); assert.match(result.stderr, /returned no HostName/);
  assert.ok(calls().every(row => row.name !== "scp"));
}));
test("agent rejects a HostName with unsupported characters", () => fixture(({ run, calls }) => {
  const result = run(["agent", "EV2", "--skip-build"], { HOSTNAME_VALUE: "1.2.3.4;rm" });
  assert.equal(result.status, 1); assert.match(result.stderr, /unsupported HostName/);
  assert.ok(calls().every(row => row.name !== "scp"));
}));
test("web uses requested port in user service and resolves HostName for http address", () => fixture(({ run, calls }) => {
  const result = run(["web", "EV2", "--port", "4400"]);
  assert.equal(result.status, 0, result.stderr);
  const rows = calls();
  assert.deepEqual(rows.map(row => row.name), ["pnpm", "ssh", "ssh", "scp", "scp", "ssh", "ssh"]);
  assert.deepEqual(rows[0].args, ["build:web"]);
  assert.match(rows[1].args[1], /sudo loginctl enable-linger/);
  assert.deepEqual(rows[3].args, ["-r", "apps/web/dist/.", "EV2:actspace-web/"]);
  assert.deepEqual(rows[4].args, ["scripts/web-static-server.py", "EV2:actspace-web-server.py"]);
  assert.match(rows[5].args[1], /ExecStart=\/usr\/bin\/python3 %h\/actspace-web-server.py %h\/actspace-web 4400/);
  assert.match(rows[5].args[1], /systemctl --user daemon-reload && systemctl --user enable --now actspace-web-dev && systemctl --user restart actspace-web-dev/);
  assert.deepEqual(rows[6].args, ["-G", "EV2"]);
  assert.match(result.stdout, /http:\/\/192.0.2.10:4400\//);
}));
test("skip-build omits the build and uses default web port", () => fixture(({ run, calls }) => {
  assert.equal(run(["web", "EV2", "--skip-build"]).status, 0);
  assert.ok(calls().every(row => row.name !== "pnpm"));
  assert.match(calls().find(row => row.args[1]?.includes("ExecStart" )).args[1], /actspace-web 4318/);
}));
test("invalid arguments exit 2", () => fixture(({ run }) => {
  for (const args of [[], ["other", "EV2"], ["agent"], ["agent", "-bad"], ["agent", "user@host"], ["web", "EV2", "--port", "0"], ["web", "EV2", "--port", "65536"], ["web", "EV2", "--port"], ["agent", "EV2", "--port", "4318"], ["web", "EV2", "--unknown"]]) {
    const result = run(args); assert.equal(result.status, 2); assert.match(result.stderr, /Usage:/);
  }
}));
test("remote failure identifies the step and stops further commands", () => fixture(({ run, calls }) => {
  const result = run(["agent", "EV2", "--skip-build"], { FAIL_STEP: "rm -rf" });
  assert.equal(result.status, 1); assert.match(result.stderr, /agent prepare failed/);
  assert.equal(calls().length, 2);
}));
test("disabled linger fails before uploading web files", () => fixture(({ run, calls }) => {
  const result = run(["web", "EV2", "--skip-build"], { FAIL_STEP: "loginctl show-user" });
  assert.equal(result.status, 1); assert.match(result.stderr, /web linger check failed/); assert.equal(calls().length, 1);
}));
