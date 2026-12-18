import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { posixShell } from "../run-bash.mjs";

const installer = resolve("scripts/agent-cli/install.sh");
const windows = process.platform === "win32";
const { sh, env: shellEnv } = posixShell();
function shell(code, args = [], env = shellEnv) {
  return spawnSync(sh, ["-c", '. "$1"; shift; ' + code, "test", installer, ...args], { encoding: "utf8", env: { ...env, ACTSPACE_INSTALL_LIBRARY: "1" } });
}
test("resolves latest and selects numerically newest Node 22 rather than mirror alias/order", () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-release-"));
  try {
    const latest = join(root, "latest.json"), index = join(root, "index.json");
    writeFileSync(latest, JSON.stringify({ name: "@example/agent-cli", version: "1.2.3-rc.1", dist: { tarball: "irrelevant" } }));
    writeFileSync(index, JSON.stringify([{ version: "v24.1.0" }, { version: "v22.9.0" }, { version: "v22.20.1" }, { version: "v22.20.0" }]));
    assert.equal(shell('latest_version "$1"', [latest]).stdout.trim(), "1.2.3-rc.1");
    assert.equal(shell('node_version "$1"', [index]).stdout.trim(), "v22.20.1");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("checks the selected archive against SHASUMS and rejects tampering or missing entry", () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-checksum-"));
  try {
    const file = "node-v22.20.1-linux-arm64.tar.xz";
    writeFileSync(join(root, file), "verified");
    const hash = createHash("sha256").update("verified").digest("hex");
    writeFileSync(join(root, "SHASUMS256.txt"), `${hash}  ${file}\n`);
    assert.equal(shell('verify_node "$1" "$2"', [root, file]).status, 0);
    writeFileSync(join(root, file), "tampered");
    assert.notEqual(shell('verify_node "$1" "$2"', [root, file]).status, 0);
    assert.notEqual(shell('verify_node "$1" missing', [root]).status, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("generates system and user units with private Node, explicit systemd mode and the right boot target", () => {
  for (const [home, target] of [["/root", "multi-user.target"], ["/home/alice", "default.target"]]) {
    const result = shell('service_file "$1" @example/agent-cli "$2"', [home, target]);
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.stdout, /EnvironmentFile/);
    assert.ok(result.stdout.includes(`WorkingDirectory=${home}\n`));
    assert.ok(result.stdout.includes(`Environment="HOME=${home}"`));
    assert.ok(result.stdout.includes(`ExecStart="${home}/.actspace/runtime/current/bin/node" "${home}/.actspace/node_modules/@example/agent-cli/bin/actspace-agent" host serve --systemd`));
    assert.ok(result.stdout.includes(`WantedBy=${target}`));
    assert.match(result.stdout, /Restart=always/);
  }
  assert.ok(shell('service_file "$1" @example/agent-cli default.target', ["/home/percent%user"]).stdout.includes("percent%%user"));
});
test("rejects HOME with spaces or newlines before installing or emitting a unit", () => {
  for (const home of ["/home/space user", "/home/line\nbreak"]) {
    const env = { ...shellEnv, HOME: home, ACTSPACE_INSTALL_LIBRARY: "0" };
    const install = spawnSync(sh, [installer], { encoding: "utf8", env });
    // MSYS splits a newline passed through Windows argv. Pass the exact value via HOME.
    const unit = shell('service_file "$HOME" @example/agent-cli default.target', [], env);
    for (const result of [install, unit]) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /HOME containing spaces or newlines is unsupported/);
      assert.equal(result.stdout, "");
    }
  }
});
test("installer parses as POSIX sh", () => { execFileSync(sh, ["-n", installer], { env: shellEnv }); });

for (const mode of ["registry", "local", "missing", "duplicate", "missing-platform"]) test(`user installation: ${mode} packages, service and upgrade`, () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-install-"));
  try {
    const home = join(root, "home"), fixtures = join(root, "fixtures"), mocks = join(root, "mocks");
    const release = "node-v22.20.1-linux-x64";
    const nodeRoot = join(fixtures, release);
    for (const path of [home, mocks, join(nodeRoot, "bin"), join(nodeRoot, "lib/node_modules/npm/bin")]) mkdirSync(path, { recursive: true });
    const executable = (name, text) => { writeFileSync(name, text, { mode: 0o755 }); };
    executable(join(nodeRoot, "bin/node"), '#!/bin/sh\nexec "$FIXTURE_NODE" "$@"\n');
    writeFileSync(join(fixtures, "cli.js"), `const fs=require('node:fs'),p=require('node:path');const a=process.argv.slice(2);fs.appendFileSync(process.env.TRACE,JSON.stringify(a)+'\\n');if(a[0]==='host'){fs.writeFileSync(a[3],JSON.stringify({workspaces:[{path:process.env.HOME}]}));}else if(a[0]==='pair'){console.log('actspace://192.168.1.2:4317/ABCD-EFGH');}else console.log(JSON.stringify({role:process.env.TEST_ROLE||'hand'}));`);
    writeFileSync(join(nodeRoot, "lib/node_modules/npm/bin/npm-cli.js"), `const fs=require('node:fs'),p=require('node:path'),a=process.argv.slice(2);fs.appendFileSync(process.env.TRACE,JSON.stringify(a)+'\\n');const prefix=a[a.indexOf('--prefix')+1],dir=p.join(prefix,'node_modules/@actspace/agent-cli/bin');fs.mkdirSync(dir,{recursive:true});fs.copyFileSync(p.join(process.env.FIXTURES,'cli.js'),p.join(dir,'actspace-agent'));`);
    const archive = `${release}.tar.xz`;
    execFileSync("tar", ["-cJf", archive, release], { cwd: fixtures, env: shellEnv });
    // Read through a child Node so the fixture setup remains synchronous like shell execution.
    const checksum = execFileSync(process.execPath, ["-e", "process.stdout.write(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))", join(fixtures, archive)], { encoding: "utf8" });
    writeFileSync(join(fixtures, "SHASUMS256.txt"), `${checksum}  ${archive}\n`);
    writeFileSync(join(fixtures, "index.json"), '[{"version":"v22.20.1"}]');
    writeFileSync(join(fixtures, "latest"), '{"version":"2.3.4"}');
    executable(join(mocks, "uname"), '#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo x86_64;; esac\n');
    executable(join(mocks, "getconf"), '#!/bin/sh\necho "glibc 2.36"\n');
    // The Linux installer needs symbolic links. Exercise the same -sfn targets
    // with disposable copies on Windows, without requesting symlink privileges.
    if (windows) executable(join(mocks, "ln"), '#!/bin/sh\n[ "$1" = -sfn ] || exit 1\nexec cp -RT "$2" "$3"\n');
    executable(join(mocks, "id"), '#!/bin/sh\ncase "$1" in -u) echo 1000;; -un) echo alice;; esac\n');
    for (const tool of ["systemctl"]) executable(join(mocks, tool), `#!/bin/sh\necho '${tool}' "$@" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" >> "$TRACE"\n`);
    executable(join(mocks, "loginctl"), '#!/bin/sh\necho loginctl "$@" >> "$TRACE"\ncase "$1" in show-user) echo "Linger=${TEST_LINGER:-no}";; enable-linger) exit "${TEST_LINGER_EXIT:-0}";; esac\n');
    executable(join(mocks, "sudo"), '#!/bin/sh\necho sudo "$@" >> "$TRACE"\nexit "${TEST_SUDO_EXIT:-1}"\n');
    executable(join(mocks, "curl"), `#!/bin/sh\nfor arg do case "$arg" in http*) url=$arg;; esac; done\nwhile [ "$1" != -o ]; do shift; done\ncp "$FIXTURES/\${url##*/}" "$2"\n`);
    const trace = join(root, "trace");
    const env = { ...shellEnv, HOME: home, PATH: [mocks, shellEnv.PATH].join(delimiter), FIXTURES: fixtures, FIXTURE_NODE: process.execPath.replaceAll("\\", "/"), TRACE: trace, ACTSPACE_REGISTRY: "http://local.registry", ACTSPACE_INSTALL_LIBRARY: "0" };
    const install = () => execFileSync(sh, [installer], { env, encoding: "utf8" });
    const lookup = shell('for tool in curl uname id systemctl; do command -v "$tool"; done', [], env);
    assert.equal(lookup.status, 0, lookup.stderr);
    assert.deepEqual(lookup.stdout.trim().split("\n").map(path => path.split("/").slice(-2).join("/")), ["mocks/curl", "mocks/uname", "mocks/id", "mocks/systemctl"]);
    env.XDG_RUNTIME_DIR = "";
    const denied = spawnSync(sh, [installer], { env: { ...env, TEST_LINGER_EXIT: "1" }, encoding: "utf8" });
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /^Cannot enable linger for alice\.\nRun on the server:  sudo loginctl enable-linger alice\nThen rerun the installer\.\n$/);
    assert.equal(existsSync(join(home, ".actspace")), false);
    assert.doesNotMatch(readFileSync(trace, "utf8"), /install|curl|systemctl/);
    assert.match(readFileSync(trace, "utf8"), /sudo -n loginctl enable-linger alice/);
    rmSync(trace);
    const deniedAlias = spawnSync(sh, [installer], { env: { ...env, TEST_LINGER_EXIT: "1", ACTSPACE_SSH_ALIAS: "EV2" }, encoding: "utf8" });
    assert.notEqual(deniedAlias.status, 0);
    assert.equal(deniedAlias.stderr.trimEnd().split("\n").at(-1), "Then run again:     pnpm deploy:dev:agent EV2 --skip-build");
    assert.equal(existsSync(join(home, ".actspace")), false);
    rmSync(trace);
    if (mode === "registry") {
      const sudoHome = join(root, "home-sudo");
      mkdirSync(sudoHome);
      const viaSudo = spawnSync(sh, [installer], { env: { ...env, HOME: sudoHome, TEST_LINGER_EXIT: "1", TEST_SUDO_EXIT: "0" }, encoding: "utf8" });
      assert.equal(viaSudo.status, 0, viaSudo.stderr);
      assert.match(readFileSync(trace, "utf8"), /sudo -n loginctl enable-linger alice/);
      rmSync(trace);
    }
    if (mode !== "registry") {
      env.ACTSPACE_PACKAGE_DIR = fixtures;
      if (mode !== "missing") writeFileSync(join(fixtures, "agent-cli-2.3.4.tgz"), "fixture");
      if (mode !== "missing-platform") writeFileSync(join(fixtures, "agent-cli-linux-x64-2.3.4.tgz"), "fixture");
      if (mode === "duplicate") writeFileSync(join(fixtures, "agent-cli-2.3.5.tgz"), "fixture");
      // Any latest lookup must fail in local mode.
      rmSync(join(fixtures, "latest"));
      if (["missing", "duplicate", "missing-platform"].includes(mode)) {
        const failed = spawnSync(sh, [installer], { env, encoding: "utf8" });
        assert.notEqual(failed.status, 0);
        assert.match(failed.stderr, mode === "missing-platform" ? /Missing platform package/ : /exactly one agent-cli/);
        return;
      }
    }
    assert.match(install(), /ActSpace Agent 2\.3\.4 installed/);
    const secrets = join(home, ".actspace/secrets.json"), data = join(home, ".actspace/saved-data");
    writeFileSync(secrets, "preserved", { mode: 0o600 }); writeFileSync(data, "saved");
    const firstTrace = readFileSync(trace, "utf8");
    env.TEST_LINGER = "yes";
    env.TEST_LINGER_EXIT = "1"; // Already enabled: must never attempt the denied enable operation.
    const plain = install();
    assert.match(plain, /actspace:\/\/192\.168\.1\.2:4317/);
    assert.match(plain, /Cloud public IP differs/);
    const output = readFileSync(trace, "utf8");
    assert.match(output, /^\["pair"\]$/m);
    assert.doesNotMatch(output, /sudo/);
    if (mode === "registry") assert.match(output, /@actspace\/agent-cli@2\.3\.4/);
    else {
      const invocation = output.split("\n").filter(line => line.startsWith('["install"')).map(line => JSON.parse(line))[0];
      assert.deepEqual(invocation.slice(-2).map(path => resolve(path)), [join(fixtures, "agent-cli-linux-x64-2.3.4.tgz"), join(fixtures, "agent-cli-2.3.4.tgz")]);
      assert.ok(invocation.includes("--registry"));
      assert.doesNotMatch(output, /@actspace\/agent-cli@/);
    }
    assert.match(firstTrace, /loginctl enable-linger alice/);
    assert.equal(output.split("loginctl enable-linger alice").length - 1, 1);
    assert.match(output, /XDG_RUNTIME_DIR=\/run\/user\/1000/);
    assert.match(output, /systemctl --user restart actspace-agent.service/);
    assert.equal(output.split('"host","init"').length - 1, 1);
    assert.equal(readFileSync(secrets, "utf8"), "preserved");
    assert.equal(readFileSync(data, "utf8"), "saved");
    if (!windows) assert.equal(statSync(secrets).mode & 0o777, 0o600);
    env.ACTSPACE_PAIR_ADDRESS = "192.0.2.10"; env.ACTSPACE_SSH_ALIAS = "EV2";
    const paired = install();
    assert.doesNotMatch(paired, /Cloud public IP differs/);
    assert.match(readFileSync(trace, "utf8"), /^\["pair","--address","192\.0\.2\.10","--ssh-alias","EV2"\]$/m);
    assert.match(paired, /^Mode: hand$/m);
    assert.match(readFileSync(trace, "utf8"), /"init","--config",.*,"--systemd"/);
    assert.match(install(), /^Mode: hand$/m);
    env.TEST_ROLE = "agent";
    env.ACTSPACE_MODEL_KEY_FILE = join(home, "fixture-key");
    writeFileSync(env.ACTSPACE_MODEL_KEY_FILE, "isolated-test-value");
    Object.assign(env, { ACTSPACE_MODEL_PROVIDER: "fixture", ACTSPACE_MODEL_TYPE: "openai-completions", ACTSPACE_MODEL_NAME: "m", ACTSPACE_MODEL_BASE_URL: "http://127.0.0.1" });
    assert.match(install(), /^Mode: agent$/m);
    const commands = readFileSync(trace, "utf8");
    assert.match(commands, /"model","add",.*"--key-stdin"/);
    assert.doesNotMatch(commands, /isolated-test-value/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
