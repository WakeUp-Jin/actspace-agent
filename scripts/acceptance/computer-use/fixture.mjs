import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const actions = {
  A: new Set([
    "status",
    "front",
    "restore",
    "move",
    "resize",
    "minimize",
    "close",
    "rebuild",
    "sibling",
    "unsibling",
    "next",
    "advance",
    "hide",
    "inject",
    "calibrate",
  ]),
  B: new Set(["status", "front", "restore", "cover", "away", "pulse", "partial"]),
};
const triggers = new Set(["dragStart", "leftDown", "leftUp", "keyUp", "edit"]);
const directory = fileURLToPath(new URL(".", import.meta.url));
const childEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };

function parse(line, background = false) {
  const words = line.trim().split(/\s+/u);
  if (words.length === 1 && ["status", "quit", "cancel"].includes(words[0])) return { action: words[0] };
  if (background && words.length === 1 && words[0] === "baseline") return { action: "baseline" };
  const [command, arg] = words;
  if (
    background &&
    words.length === 2 &&
    command === "A" &&
    ["accept-first", "default-first", "native-button"].includes(arg)
  ) {
    return { role: "A", action: arg };
  }
  const prefix = words.length === 4;
  const [role, action] = prefix ? words.slice(2) : words;
  if ((role !== "A" && role !== "B") || !actions[role].has(action)) return;
  if (background && (action === "front" || action === "minimize")) return;
  if (!background && action === "partial") return;
  if (words.length === 2) return { role, action };
  if (prefix && command === "when" && triggers.has(arg)) return { role, action, when: arg };
  if (prefix && command === "after" && /^\d{1,5}$/.test(arg) && Number(arg) <= 60_000) {
    return { role, action, after: Number(arg) };
  }
}

// Dedicated app bundles make A and B distinct top-level applications in the system picker.
function build(out, background) {
  mkdirSync(out, { mode: 0o700 });
  const paths = {};
  for (const role of ["A", "B"]) {
    const name = `ActSpace Fixture ${role}`;
    const contents = join(out, `${name}.app`, "Contents");
    const macOS = join(contents, "MacOS");
    mkdirSync(macOS, { recursive: true });
    paths[role] = join(macOS, `Fixture${role}`);
    writeFileSync(
      join(contents, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundleIdentifier</key><string>local.actspace.fixture.${role}${background ? `.${randomUUID()}` : ""}</string>
${background ? "<key>LSUIElement</key><true/>" : ""}
<key>CFBundleExecutable</key><string>Fixture${role}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>\n`,
    );
  }
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  execFileSync(
    "/usr/bin/xcrun",
    [
      "swiftc",
      "-swift-version",
      "5",
      "-warnings-as-errors",
      "-target",
      `${arch}-apple-macosx15.2`,
      "Scenario.swift",
      "Background.swift",
      "Board.swift",
      "SelfTest.swift",
      "main.swift",
      "-o",
      paths.A,
    ],
    { cwd: directory, env: childEnv, stdio: "inherit" },
  );
  copyFileSync(paths.A, paths.B);
  if (background) {
    // swiftc signs a Mach-O executable, not the enclosing bundle. Sign both
    // finished apps locally after copying, each with its own Info.plist.
    for (const executable of Object.values(paths)) {
      const bundle = dirname(dirname(dirname(executable)));
      const options = { env: childEnv, stdio: "inherit" };
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", bundle], options);
      execFileSync("/usr/bin/codesign", ["--verify", "--strict", bundle], options);
    }
  }
  return paths;
}

function backgroundReady(entry, neighbor) {
  return (
    entry.background === true &&
    entry.key === false &&
    entry.active === false &&
    entry.frontmost === false &&
    entry.visible === true &&
    Number.isSafeInteger(entry.pid) &&
    entry.pid > 0 &&
    Number.isSafeInteger(entry.windowID) &&
    entry.windowID > 0 &&
    (!neighbor || (entry.pid !== neighbor.pid && entry.windowID !== neighbor.windowID))
  );
}

function check(paths, background) {
  assert.deepEqual(parse("when dragStart B cover"), { role: "B", action: "cover", when: "dragStart" });
  assert.deepEqual(parse("after 1500 A move"), { role: "A", action: "move", after: 1500 });
  assert.deepEqual(parse("A hide"), { role: "A", action: "hide" });
  assert.deepEqual(parse("quit"), { action: "quit" });
  for (const line of ["A click", "B key", "C front", "B sibling", "after 60001 B front", "A show", "A hide extra"]) {
    assert.equal(parse(line), undefined);
  }
  console.log("Controller command checks 11/11 passed");
  for (const line of ["A front", "B front", "when edit B front", "after 0 A front", "A minimize", "A baseline"]) {
    assert.equal(parse(line, true), undefined);
  }
  for (const line of [
    "status",
    "A sibling",
    "A unsibling",
    "B cover",
    "B away",
    "after 500 A move",
    "when edit B pulse",
  ]) {
    assert.deepEqual(parse(line, true), parse(line));
    assert.ok(parse(line, true));
  }
  assert.equal(parse("baseline"), undefined);
  assert.deepEqual(parse("baseline", true), { action: "baseline" });
  assert.equal(parse("B partial"), undefined);
  assert.deepEqual(parse("B partial", true), { role: "B", action: "partial" });
  console.log("Background command checks 17/17 passed");
  for (const action of ["default-first", "accept-first", "native-button"]) {
    assert.deepEqual(parse(`A ${action}`, true), { role: "A", action });
    assert.equal(parse(`A ${action}`), undefined);
    assert.equal(parse(`B ${action}`, true), undefined);
    assert.equal(parse(`A2 ${action}`, true), undefined);
    assert.equal(parse(`when leftDown A ${action}`, true), undefined);
  }
  console.log("Explicit background A click controls 15/15 passed");
  const ready = { background: true, key: false, active: false, frontmost: false, visible: true, pid: 3, windowID: 4 };
  assert.equal(backgroundReady(ready, { pid: 1, windowID: 2 }), true);
  for (const invalid of [
    { background: false },
    { active: true },
    { key: true },
    { frontmost: true },
    { frontmost: undefined },
    { visible: false },
    { windowID: 0 },
    { pid: 0 },
    { pid: 1 },
    { windowID: 2 },
  ]) {
    assert.equal(backgroundReady({ ...ready, ...invalid }, { pid: 1, windowID: 2 }), false);
  }
  console.log("Background ready checks 11/11 passed");
  execFileSync(paths.A, ["--self-test", background ? "accessory" : "regular"], { env: childEnv, stdio: "inherit" });
  const pipes = privatePipes("test");
  try {
    writeSync(pipes.writer, "ping\n");
    execFileSync(paths.B, ["--self-test-pipes", pipes.directory], {
      env: childEnv,
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 5000,
    });
    pipes.connected();
    const buffer = Buffer.alloc(5);
    assert.equal(readSync(pipes.reader, buffer), 5);
    assert.equal(buffer.toString(), "pong\n");
  } finally {
    pipes.connected();
    closeSync(pipes.reader);
    closeSync(pipes.writer);
  }
  console.log("Private FIFO round trip passed");
}

// LaunchServices owns the app. Two private pipes keep commands and events separate
// from open(1), whose PID and exit status are not those of the app.
function privatePipes(role) {
  const out = mkdtempSync(join(tmpdir(), "actspace-fixture-"));
  const input = join(out, `${role}.commands`);
  const output = join(out, `${role}.events`);
  execFileSync("/usr/bin/mkfifo", ["-m", "600", input, output], { env: childEnv });
  // Keep both ends open until the child starts or the launcher fails. No blocked
  // reader/writer if the application cannot launch.
  const keepers = [openSync(input, "r+"), openSync(output, "r+")];
  const writer = openSync(input, "w");
  const reader = openSync(output, "r");
  function connected() {
    if (!keepers.length) return;
    for (const fd of keepers.splice(0)) closeSync(fd);
    for (const path of [input, output]) unlinkSync(path);
    rmdirSync(out);
  }
  return { directory: out, input, output, reader, writer, connected };
}

function launchBackground(executable, args, out) {
  const app = dirname(dirname(dirname(executable)));
  const { directory, input, output, reader, writer, connected } = privatePipes(args[0]);
  const commands = createWriteStream(input, { fd: writer });
  const events = createReadStream(output, { fd: reader });
  const diagnostics = openSync(join(out, `${args[0]}.launcher.log`), "wx", 0o600);
  const child = spawn("/usr/bin/open", ["-g", "-n", "-W", app, "--args", ...args, "--background", directory], {
    env: childEnv,
    cwd: out,
    stdio: ["ignore", "ignore", diagnostics],
  });
  closeSync(diagnostics);
  events.once("data", connected);
  child.once("close", connected);
  return { child, commands, events };
}

// The parent accepts a narrow set of fixture-only operations. It never injects input.
function run(paths, out, history, background) {
  const processes = new Map();
  const timers = new Set();
  const snapshot = {};
  let armed;
  let closing = false;
  const terminal = createInterface({ input: process.stdin, terminal: false });
  function record(item) {
    const line = JSON.stringify({ controllerMs: Date.now(), ...item });
    appendFileSync(join(out, "events.jsonl"), `${line}\n`, { mode: 0o600 });
    if (!item.counts || item.event === "status" || item.event === "ready") console.log(line);
    else console.log(`${item.ms} ${item.role} ${item.event} ${item.zone ?? ""}`.trimEnd());
  }
  function cancel() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    armed = undefined;
  }
  function stop() {
    if (closing) return;
    closing = true;
    cancel();
    terminal.close();
    for (const { child, commands } of processes.values()) {
      commands.end("quit\n");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2500);
      child.once("close", () => clearTimeout(timer));
    }
  }
  function send({ role, action }) {
    const instance = processes.get(role);
    if (!instance || closing) return;
    record({ event: "command", role, action });
    instance.commands.write(`${action}\n`);
  }
  function launch(role) {
    const args = role === "A" && history ? [role, "--history"] : [role];
    let instance;
    if (background) {
      instance = launchBackground(paths[role], args, out);
    } else {
      const child = spawn(paths[role], args, { env: childEnv, cwd: out, stdio: ["pipe", "pipe", "ignore"] });
      instance = { child, commands: child.stdin, events: child.stdout };
    }
    const { child, commands, events } = instance;
    processes.set(role, instance);
    const fail = (reason) => {
      process.exitCode = 1;
      record({ event: "fixtureError", role, reason, diagnostics: background ? `${role}.launcher.log` : undefined });
      stop();
    };
    const timeout = background ? setTimeout(() => fail("readyTimeout"), 15_000) : undefined;
    child.on("error", (error) => fail(error.code ?? "launch"));
    events.on("error", (error) => fail(error.code ?? "read"));
    commands.on("error", (error) => {
      if (!closing) fail(error.code ?? "write");
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      processes.delete(role);
      commands.destroy();
      record({ event: "exit", role, code, signal, launcher: background });
      if (!closing || signal || code !== 0) fail("unexpectedExit");
    });
    createInterface({ input: events }).on("line", (line) => {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        fail("invalidEvent");
        return;
      }
      if (entry.role !== role && !(role === "A" && entry.role === "A2")) return fail("invalidRole");
      if (entry.event === "ready") {
        clearTimeout(timeout);
        if (background && !backgroundReady(entry, role === "A" ? snapshot.B : undefined)) {
          record(entry);
          return fail("invalidReady");
        }
      }
      entry.application = role;
      record(entry);
      snapshot[entry.role] = entry;
      const temp = join(out, "state.tmp");
      writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600 });
      renameSync(temp, join(out, "state.json"));
      if (!closing && entry.event === "ready" && role === "B" && !processes.has("A")) launch("A");
      if (entry.role === "A" && armed && entry.event === armed.when) {
        const trigger = armed;
        armed = undefined;
        send(trigger);
      }
    });
  }
  terminal.on("line", (line) => {
    const item = parse(line, background);
    if (!item) return record({ event: "invalidCommand" });
    if (item.action === "quit") return stop();
    if (item.action === "cancel") {
      cancel();
      return record({ event: "cancelled" });
    }
    if (!item.role) {
      for (const role of processes.keys()) send({ role, action: item.action });
      return;
    }
    if (item.when) {
      armed = item;
      return record({ event: "armed", ...item });
    }
    if (item.after !== undefined) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        send(item);
      }, item.after);
      timers.add(timer);
      return record({ event: "scheduled", ...item });
    }
    send(item);
  });
  terminal.on("close", stop);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  launch("B");
}

const [mode, destination, ...options] = process.argv.slice(2);
const background = options.includes("--background");
if (
  process.platform !== "darwin" ||
  !["check", "run"].includes(mode) ||
  !destination ||
  destination.startsWith("--") ||
  new Set(options).size !== options.length ||
  options.some((option) => option !== "--background" && !(mode === "run" && option === "--history"))
) {
  console.error("macOS 15.2+  ·  node fixture.mjs check|run NEW_DIRECTORY [--background] [--history]");
  process.exit(64);
}
const out = resolve(destination);
try {
  const paths = build(out, background);
  if (mode === "check") check(paths, background);
  else run(paths, out, options.includes("--history"), background);
} catch (error) {
  console.error(error.code === "EEXIST" ? "Choose a new output directory." : "Fixture setup or self-test failed.");
  process.exitCode = 1;
}
