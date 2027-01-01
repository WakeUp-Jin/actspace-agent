import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
const bin = resolve("bin/actspace.mjs"), launcher = resolve("bin/actspace");
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
function run(args: string[], env: NodeJS.ProcessEnv, input = "", command = process.execPath) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, command === process.execPath ? [bin, ...args] : args, { env: { ...process.env, ACTSPACE_ENTRANCE: "", ACTSPACE_TOKEN: "", ...env }, stdio: "pipe" });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", b => { stdout += b; }); child.stderr.setEncoding("utf8").on("data", b => { stderr += b; });
    child.on("error", reject); child.on("close", code => resolve({ code, stdout, stderr })); child.stdin.end(input);
  });
}
async function fakeEntrance() {
  const root = await mkdtemp(join(tmpdir(), "ee-cli-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const address = process.platform === "win32" ? `\\\\.\\pipe\\ee-cli-${Date.now()}` : join(root, "socket");
  const received: any[] = [];
  let response: unknown = { id: 1, ok: true, result: { messageId: "ok" } };
  const server = createServer(socket => {
    let input = "";
    socket.setEncoding("utf8").on("data", b => { input += b; if (input.includes("\n")) { received.push(JSON.parse(input)); socket.end(JSON.stringify(response) + "\n"); } });
  });
  await new Promise<void>(resolve => server.listen(address, resolve));
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return { address, received, setResponse: (next: unknown) => { response = next; } };
}
it("sends every command's exact method/params and supports stdin", async () => {
  const f = await fakeEntrance();
  const cases: Array<[string[], string, unknown, string?]> = [
    [["space", "message", "--to", "coordinator", "--to", "Coder", "hello"], "space.message", { to: ["coordinator", "Coder"], text: "hello" }],
    [["space", "message", "--to", "coordinator"], "space.message", { to: ["coordinator"], text: "from stdin\n" }, "from stdin\n"],
    [["space", "board", "--section", "tasks", "--assignee", "Coder", "--status", "assigned"], "space.board.read", { section: "tasks", assignee: "Coder", status: "assigned" }],
    [["space", "board", "--under", "T1", "--depth", "2", "--limit", "20", "--cursor", "20"], "space.board.read", { under: "T1", depth: 2, limit: 20, cursor: "20" }],
    [["space", "board", "--task", "T4"], "space.board.read", { taskId: "T4" }],
    [["space", "board", "--status", "planned"], "space.board.read", { status: "planned" }],
    [["space", "board", "update-task", "T1", "--status", "done", "--note", "ready"], "space.board.update-task", { taskId: "T1", status: "done", note: "ready" }],
    [["space", "board", "post-notice", "-"], "space.board.post-notice", { text: "notice" }, "notice"],
    [["space", "board", "withdraw-notice", "N1"], "space.board.withdraw-notice", { noticeId: "N1" }],
    [["space", "present", "report.md", "--description", "report"], "space.present", { path: "report.md", description: "report" }],
    [["--skill"], "meta.skill", {}],
  ];
  for (const [args, method, params, input] of cases) {
    const result = await run(args, { ACTSPACE_ENTRANCE: f.address, ACTSPACE_TOKEN: "token" }, input);
    expect(result).toEqual({ code: 0, stdout: '{"messageId":"ok"}\n', stderr: "" });
    expect(f.received.at(-1)).toEqual({ id: 1, method, params, token: "token" });
  }
  const noToken = await run(["space", "board"], { ACTSPACE_ENTRANCE: f.address, ACTSPACE_TOKEN: undefined });
  expect(noToken.code).toBe(0);
  expect(f.received.at(-1)).not.toHaveProperty("token");
  f.setResponse({ id: 1, ok: true, result: "# manual\ncommands" });
  expect((await run(["--skill"], { ACTSPACE_ENTRANCE: f.address })).stdout).toBe(JSON.stringify("# manual\ncommands") + "\n");
});
it("keeps multibyte text intact across stdin pipe reads", async () => {
  const f = await fakeEntrance();
  const body = "中文🌕".repeat(14_000) + "\r\n完";
  const result = await run(["space", "message", "--to", "本机 成员", "-"], { ACTSPACE_ENTRANCE: f.address }, body);
  expect(result.code).toBe(0);
  expect(f.received).toHaveLength(1);
  expect(f.received[0].params.text).not.toContain("\uFFFD");
  expect(f.received[0].params.text).toBe(body);
});

it("returns error/usage/connection codes 1/2/3 and local version code 0", async () => {
  const f = await fakeEntrance();
  f.setResponse({ id: 1, ok: false, error: { code: "MEMBER_ONLY", message: "成员身份" } });
  expect(await run(["space", "board"], { ACTSPACE_ENTRANCE: f.address })).toEqual({ code: 1, stdout: "", stderr: "MEMBER_ONLY: 成员身份\n" });
  for (const args of [["space", "message"], ["space", "board", "update-task"], ["space", "present"], ["space", "board", "--section", "bad"], ["space", "board", "--bad", "x"], ["space", "board", "--depth", "two"], ["space", "board", "--limit", "0"], ["space", "board", "update-task", "T1", "--status", "planned"], ["space", "present", "a", "b"]]) {
    const result = await run(args, {});
    expect(result.code).toBe(2); expect(result.stderr).toContain("actspace");
  }
  expect(await run(["space", "board"], { ACTSPACE_ENTRANCE: join(tmpdir(), "ee-does-not-exist.sock") })).toEqual({ code: 3, stdout: "", stderr: "连不上 ActSpace，它可能没在运行\n" });
  expect(await run(["--version"], {})).toEqual({ code: 0, stdout: "0.1.0\n", stderr: "" });
});
it.skipIf(process.platform === "win32")("uses ACTSPACE_NODE for the launcher and confines Electron's env to that process", async () => {
  const result = await run(["--version"], { ACTSPACE_NODE: process.execPath }, "", launcher);
  expect(result).toEqual({ code: 0, stdout: "0.1.0\n", stderr: "" });
  const root = await mkdtemp(join(tmpdir(), "ee-launcher-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const trace = join(root, "trace"), node = join(root, "node");
  await writeFile(node, '#!/bin/sh\nprintf "%s" "$ELECTRON_RUN_AS_NODE" > "$TRACE"\nexec "$REAL_NODE" "$@"\n', { mode: 0o755 });
  const observed = spawnSync("sh", ["-c", 'unset ELECTRON_RUN_AS_NODE; "$LAUNCHER" --version; printf "after=%s" "${ELECTRON_RUN_AS_NODE-unset}"'], { encoding: "utf8", env: { ...process.env, LAUNCHER: launcher, ACTSPACE_NODE: node, REAL_NODE: process.execPath, TRACE: trace } });
  expect(observed.status).toBe(0); expect(observed.stdout).toBe("0.1.0\nafter=unset");
  const { readFile } = await import("node:fs/promises");
  expect(await readFile(trace, "utf8")).toBe("1");
});

it("tells the engine a sandbox-blocked socket (EPERM) from a missing entrance (Codex workspace-write, acceptance E10)", async () => {
  const { connectFailureMessage } = await import("../index.js");
  expect(connectFailureMessage(Object.assign(new Error("connect EPERM"), { code: "EPERM" }))).toContain("沙箱");
  expect(connectFailureMessage(Object.assign(new Error("connect ENOENT"), { code: "ENOENT" }))).toBe("连不上 ActSpace，它可能没在运行");
});
