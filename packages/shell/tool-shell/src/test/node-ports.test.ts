import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { getPriority, homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_COMMAND_NICE } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { HostWritableRoots, type ToolExecutionContext } from "@actspace/tool-runtime";
import type { ToolBodyResult } from "@actspace/tool-runtime";
import type { BackgroundTaskHost, BackgroundTaskSource, BackgroundTaskTerminal } from "@actspace/background-tasks";
import { createSandboxService } from "@actspace/sandbox";
import { createNodeSandboxHostPort, repoNonoPath } from "@actspace/sandbox/node-ports";
import { createNonoBackend } from "@actspace/sandbox-nono";
import { createSeatbeltBackend } from "@actspace/sandbox-seatbelt";
import { SANDBOX_CAPABILITIES, type SandboxBackend, type SandboxPolicy, type SandboxService } from "@actspace/sandbox/types";

// Windows launches a Git Bash login shell per command. Keep boot time out of the
// cancellation latency measurement and out of tests intending a foreground result.
const launchBudget = process.platform === "win32" ? 8_000 : 2_000;
const commandTestTimeout = process.platform === "win32" ? 30_000 : 5_000;
function modelText(result: ToolBodyResult) {
  return result.modelOutput.map(block => block.type === "text" ? block.text : "").join("\n");
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function workspace(): Promise<string> { const root = await mkdtemp(join(tmpdir(), "actspace-v2-node-tools-")); roots.push(root); return root; }
/** What the permission layer admitted; the executor follows its `noSandbox`. */
function admitted(noSandbox: boolean): ToolExecutionContext["admittedResources"] { return [{ kind: "process", access: "execute", commandDigest: "digest", cwd: "", dynamic: false, noSandbox }]; }
function context(sessionId = "session", notifyAgent?: (content: RuntimeJsonValue) => Promise<void>, workspaceRoot = "", noSandbox = true): ToolExecutionContext { return { admittedResources: admitted(noSandbox), pluginId: "actspace.shell-tools", name: "test", callId: "call", sessionId, workspaceRoot, agentRunId: "run", turnId: "turn", stepId: "step", signal: new AbortController().signal, capabilities: { ids: [], has: () => false, get: () => { throw new Error("missing"); } }, reportProgress: () => undefined, createArtifact: async ({ bytes, mediaType }) => ({ artifactId: "artifact", mediaType, size: bytes.byteLength, sha256: "sha" }), defer: () => undefined, ...(notifyAgent === undefined ? {} : { notifyAgent }) }; }
async function invoke(handler: ((args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext) => Promise<ToolBodyResult>) | undefined, args: Readonly<Record<string, RuntimeJsonValue>>, sessionId = "session", notifyAgent?: (content: RuntimeJsonValue) => Promise<void>, workspaceRoot = "", noSandbox = true) { if (!handler) throw new Error("handler unavailable"); return handler(args, context(sessionId, notifyAgent, workspaceRoot, noSandbox)); }

/** The real manager over a backend that records the resolved policy and runs the command unchanged. */
function recordingSandbox(options: { readonly probe?: Awaited<ReturnType<SandboxBackend["probe"]>>; readonly prepareError?: string } = {}) {
  const policies: SandboxPolicy[] = [];
  const sandbox = createSandboxService({ host: createNodeSandboxHostPort(), timing: { killGraceMs: 200, residualWaitMs: 200 } });
  sandbox.register({
    id: "fake", priority: 1,
    probe: async () => options.probe ?? { available: true, version: "1.0.0", capabilities: Object.fromEntries(SANDBOX_CAPABILITIES.map(item => [item, "full"])) as never },
    prepare: async (policy) => {
      if (options.prepareError) throw new Error(options.prepareError);
      policies.push(policy);
      return { spawn: { command: policy.argv[0], args: policy.argv.slice(1), cwd: policy.cwd, env: policy.env }, dispose: async () => undefined };
    },
  });
  return { sandbox, policies };
}
type Mode = { readonly label: string; readonly noSandbox: boolean; readonly sandbox?: () => ReturnType<typeof recordingSandbox>; readonly summary: string };
const MODES: readonly Mode[] = [
  { label: "no sandbox service, approved outside", noSandbox: true, summary: "sandboxed=false, sandbox=none" },
  { label: "sandbox service, approved outside", noSandbox: true, sandbox: () => recordingSandbox(), summary: "sandboxed=false, sandbox=none" },
  { label: "sandbox service, sandboxed", noSandbox: false, sandbox: () => recordingSandbox(), summary: "sandboxed=true, sandbox=fake" },
];

import { createNodeBashToolPorts, readLog, sandboxDenial } from "../node-ports.js";

/** Records what Bash hands to the Host registry. */
function fakeHost() {
  const sources = new Map<string, BackgroundTaskSource>(); const terminals = new Map<string, BackgroundTaskTerminal>(); const matches: { taskId: string; summary: string; line: string }[] = []; const stops: { taskId: string; summary: string }[] = []; const pruned: { sessionId: string; taskId: string }[] = [];
  const host = {
    register: async (source: BackgroundTaskSource) => { sources.set(source.taskId, source); void source.done.then(terminal => terminals.set(source.taskId, terminal)); return undefined as never; },
    notifyOutputMatch: async (taskId: string, summary: string, line: string) => { matches.push({ taskId, summary, line }); },
    notifySubscriptionStopped: async (taskId: string, summary: string) => { stops.push({ taskId, summary }); },
    markPruned: async (sessionId: string, taskId: string) => { pruned.push({ sessionId, taskId }); },
  } as unknown as BackgroundTaskHost;
  return { host, sources, terminals, matches, stops, pruned };
}
let lastHost: ReturnType<typeof fakeHost>;
/** Logs go under `dataRoot`; tests that do not look at them share the temp root. */
function createNodeToolPorts(options: Omit<Parameters<typeof createNodeBashToolPorts>[0], "background" | "dataRoot"> & { readonly sandbox?: SandboxService; readonly dataRoot?: string }) { lastHost = fakeHost(); return createNodeBashToolPorts({ ...options, dataRoot: options.dataRoot ?? options.tmpRoot, background: lastHost.host }); }
import { getBashHardRejectReason } from "../command-rules.js";
describe("shell-tools ports", () => {
  it("runs git in the registered checkout and future worktree only until revocation", async () => {
    const root = await workspace();
    const dataRoot = await realpath(await workspace());
    const repo = join(dataRoot, "harness", "repo");
    const worktree = join(dataRoot, "harness", "worktrees", "a");
    const other = join(dataRoot, "harness", "worktrees", "b");
    await mkdir(other, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    await writeFile(join(repo, "tracked"), "initial");
    execFileSync("git", ["-C", repo, "add", "tracked"]);
    execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@actspace.local", "-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
    const writableRoots = new HostWritableRoots();
    writableRoots.add(worktree, { sessionId: "a", pluginRepo: repo });
    writableRoots.add(other, { sessionId: "b", pluginRepo: repo });
    const { sandbox, policies } = recordingSandbox();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot: dataRoot, dataRoot, writableRoots, sandbox });
    const run = (cwd: string, command = "git status --short", sessionId = "a", blockMs = 5000) =>
      invoke(ports.bash, { command, cwd, blockMs }, sessionId, undefined, root, false);
    const denied = { failure: { code: "WORKSPACE_BOUNDARY_DENIED" } };
    try {
      // A background handoff also reports "completed". Wait for the actual
      // checkout before starting git in the new tree, even on a cold macOS runner.
      const added = await ports.bash!({ cwd: repo, command: `git worktree add -b edit/a '${worktree}' main` },
        { ...context("a", undefined, root, false), backgroundAllowed: false });
      expect(added.status, added.summary).toBe("completed");
      expect(await readFile(join(worktree, "tracked"), "utf8")).toBe("initial");
      const status = await run(worktree);
      expect(status.status, status.summary).toBe("completed");
      expect(await run(other)).toMatchObject(denied);
      expect(await run(worktree, "pwd", "b")).toMatchObject(denied);
      expect(await run(repo, "pwd", "c")).toMatchObject(denied);
      for (const { filesystem } of policies) {
        expect(filesystem.readWrite).toEqual(expect.arrayContaining([worktree, join(repo, ".git")]));
        expect(filesystem.readWrite).not.toContain(repo);
        expect(filesystem.readWrite).not.toContain(other);
        expect(filesystem.readWrite).not.toContain(await realpath(tmpdir()));
        expect(filesystem.denyWrite).toEqual(expect.arrayContaining([join(repo, ".git/config"), join(repo, ".git/hooks")]));
      }
      await run(worktree, "sleep 30", "a", 20);
      expect(ports.hasRunningBackgroundTask("a")).toBe(true);
      writableRoots.remove(worktree);
      await vi.waitFor(() => expect(ports.hasRunningBackgroundTask("a")).toBe(false));
      expect(await run(worktree)).toMatchObject(denied);
      expect(await run(repo)).toMatchObject(denied);
      expect(await run(root, "pwd")).toMatchObject({ status: "completed" });
      expect(policies.at(-1)!.filesystem.readWrite).not.toContain(join(repo, ".git"));
      expect(policies.at(-1)!.filesystem.readWrite).not.toContain(worktree);
      expect(await run(repo, "pwd", "b")).toMatchObject({ status: "completed" });
    } finally { await ports.dispose(); }
  }, 30_000);

  it("refuses a workspace that contains the plugin repository only for a sandboxed run", async () => {
    const root = await realpath(await workspace());
    await mkdir(join(root, "data", "harness", "repo"), { recursive: true });
    await mkdir(join(root, "data", "harness", "worktrees"), { recursive: true });
    const { sandbox, policies } = recordingSandbox();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot: join(root, "data"), dataRoot: join(root, "data"), sandbox });
    const run = (noSandbox: boolean) => invoke(ports.bash, { command: "pwd", blockMs: 5000 }, "session", undefined, root, noSandbox);
    try {
      expect(await run(false)).toMatchObject({ failure: { code: "WORKSPACE_BOUNDARY_DENIED", message: expect.stringContaining("overlaps") } });
      expect(policies).toHaveLength(0);
      expect(await run(true)).toMatchObject({ status: "completed" });
    } finally { await ports.dispose(); }
  });

  it.each(MODES)("measures real foreground commands and background termination ($label)", async mode => {
    const root = await workspace(); const tmpRoot = await workspace();
    execFileSync("git", ["init", "-q", root]);
    const recording = mode.sandbox?.();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: recording?.sandbox });
    try {
      for (const command of ["printf baseline", "git status --short --branch -uno", "git log -1 --oneline"]) {
        const started = Date.now();
        const result = await invoke(ports.bash, { command, intent: "execution baseline", blockMs: launchBudget }, "session", undefined, "", mode.noSandbox);
        console.info(JSON.stringify({ mode: mode.label, command, ms: Date.now() - started, summary: result.summary.split("\n")[0] }));
        expect(result.status).toBe(command.startsWith("git log") ? "failed" : "completed");
        expect(result.summary).toContain(mode.summary);
        expect(result.detail).toEqual([{ label: "environment", value: { sandboxed: !mode.noSandbox } }]);
      }
      const result = await invoke(ports.bash, { command: "printf ready; sleep 30", intent: "background boundary", blockMs: 30 }, "session", undefined, "", mode.noSandbox);
      expect(result.summary).toContain("block_timeout");
      const taskId = JSON.stringify(result).match(/bash_[0-9a-f-]+/)![0];
      const source = lastHost.sources.get(taskId)!;
      await vi.waitFor(async () => expect((await source.output()).text).toContain("ready"), { timeout: launchBudget });
      await source.stop("test");
      expect(lastHost.terminals.get(taskId)).toMatchObject({ status: "stopped" });
      expect(ports.hasRunningBackgroundTask("session")).toBe(false);
      if (recording) {
        expect(recording.policies).toHaveLength(mode.noSandbox ? 0 : 4);
        for (const policy of recording.policies) {
          const outputRoot = policy.scratchDir;
          expect(outputRoot).toBe(join(await realpath(tmpRoot), "scripts", "session"));
          expect(policy).toMatchObject({ purpose: "tool", isolation: "sandboxed", network: { mode: "unrestricted" }, cwd: await realpath(root), env: { TMPDIR: outputRoot, ACTSPACE_SCRATCH: outputRoot } });
          expect(policy.filesystem.readWrite).toEqual([await realpath(root), outputRoot].sort());
          const gitPaths = [join(await realpath(root), ".git", "hooks"), join(await realpath(root), ".git", "config")];
          if (process.platform === "linux") {
            expect(policy.filesystem.guardedWithinWritable).toEqual(expect.arrayContaining([".git/hooks", ".git/config"]));
            for (const path of gitPaths) expect(policy.filesystem.denyWrite).not.toContain(path);
          } else {
            expect(policy.filesystem.denyWrite).toEqual(expect.arrayContaining(gitPaths));
          }
        }
      }
    } finally { await ports.dispose(); }
  }, commandTestTimeout);

  it.each([
    ["the sandbox plugin is missing", undefined, /sandbox plugin is not loaded/],
    ["no backend is available", () => recordingSandbox({ probe: { available: false, reason: "fake missing" } }), /fake missing/],
    ["the backend cannot prepare", () => recordingSandbox({ prepareError: "profile rejected" }), /fake: profile rejected/],
  ] as const)("does not run a sandboxed command when %s", async (_label, make, reason) => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: make?.().sandbox });
    try {
      const result = await invoke(ports.bash, { command: "touch should-not-exist", intent: "sandbox refusal", blockMs: launchBudget }, "session", undefined, "", false);
      expect(result).toMatchObject({ status: "failed", failure: { code: "SANDBOX_PREPARE_FAILED", retryable: false } });
      expect(result.failure!.message).toMatch(reason);
      await expect(readFile(join(root, "should-not-exist"))).rejects.toThrow();
    } finally { await ports.dispose(); }
  });

  const repoNono = repoNonoPath(join(import.meta.dirname, "../../../../.."));
  it.runIf(process.platform === "darwin").each([
    ["seatbelt", () => createSeatbeltBackend(createNodeSandboxHostPort())],
    ...existsSync(repoNono) ? [["nono", () => createNonoBackend(createNodeSandboxHostPort({ nonoPath: repoNono }))] as const] : [],
  ] as const)("confines a sandboxed command with the real %s backend", async (id, backend) => {
    const root = await workspace(); const tmpRoot = await workspace();
    execFileSync("git", ["init", "-q", root]);
    const sandbox = createSandboxService({ host: createNodeSandboxHostPort() });
    sandbox.register(backend());
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox });
    const outside = join(homedir(), `.actspace-sandbox-probe-${process.pid}-${id}`);
    const run = (command: string) => invoke(ports.bash, { command, blockMs: 10_000 }, "session", undefined, "", false);
    try {
      const inside = await run("printf ok > inside.txt && git status --short");
      expect(inside.summary).toContain(`sandboxed=true, sandbox=${id}`);
      expect(await readFile(join(root, "inside.txt"), "utf8")).toBe("ok");
      const blocked = await run(`printf no > '${outside}'`);
      expect(blocked.status).toBe("failed");
      expect(JSON.stringify(blocked.modelOutput)).toContain("require_escalated");
      expect(existsSync(outside)).toBe(false);
      expect((await run("printf no > .git/hooks/pre-commit")).status).toBe("failed");
      expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
    } finally { await rm(outside, { force: true }); await ports.dispose(); }
  }, 30_000);

  it.runIf(process.platform === "darwin")("keeps main, config and hooks read-only while git adds a linked worktree in Seatbelt", async () => {
    const root = await workspace();
    const dataRoot = await realpath(await workspace());
    const repo = join(dataRoot, "harness", "repo");
    const worktree = join(dataRoot, "harness", "worktrees", "edit");
    await mkdir(join(dataRoot, "harness", "worktrees"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    await writeFile(join(repo, "tracked"), "original");
    execFileSync("git", ["-C", repo, "add", "tracked"]);
    execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@actspace.local", "-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
    const writableRoots = new HostWritableRoots();
    writableRoots.add(worktree, { sessionId: "session", pluginRepo: repo });
    const sandbox = createSandboxService({ host: createNodeSandboxHostPort() });
    sandbox.register(createSeatbeltBackend(createNodeSandboxHostPort()));
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot: dataRoot, dataRoot, sandbox, writableRoots });
    const run = (cwd: string, command: string) => invoke(ports.bash, { command, cwd }, "session", undefined, root, false);
    try {
      const added = await run(repo, `git worktree add -b edit/test '${worktree}' main`);
      expect(added.status, added.summary).toBe("completed");
      expect((await run(worktree, "printf changed > tracked && git add tracked")).status).toBe("completed");
      for (const path of ["tracked", ".git/hooks/pre-commit", ".git/config"]) {
        expect((await run(repo, `printf changed > ${path}`)).status).toBe("failed");
      }
      expect(await readFile(join(repo, "tracked"), "utf8")).toBe("original");
      expect(await readFile(join(repo, ".git/config"), "utf8")).toContain("[core]");
      expect(existsSync(join(repo, ".git/hooks/pre-commit"))).toBe(false);
    } finally { await ports.dispose(); }
  }, 30000);

  it("recognises a sandbox denial only for a failed sandboxed run that reports EPERM", () => {
    const sandboxed = (exitCode: number | null) => ({ isolation: "sandboxed" as const, exitCode });
    expect(sandboxDenial(sandboxed(1), "touch: /x: Operation not permitted")).toBe(true);
    expect(sandboxDenial(sandboxed(255), "npm error code EPERM\n... sudo chown -R")).toBe(true);
    expect(sandboxDenial(sandboxed(4), "error: could not write config file .git/config: Operation not permitted")).toBe(true);
    expect(sandboxDenial(sandboxed(1), "cat: locked.txt: Permission denied")).toBe(false);
    for (const exitCode of [0, 2, 126, 127, null]) expect(sandboxDenial(sandboxed(exitCode), "Operation not permitted")).toBe(false);
    for (const isolation of ["none", "inherited"] as const) expect(sandboxDenial({ isolation, exitCode: 1 }, "Operation not permitted")).toBe(false);
  });

  it("tells the model it may retry outside the sandbox, in the foreground result and the background notification", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: recordingSandbox().sandbox });
    const denied = "printf 'touch: /x: Operation not permitted\\n' >&2; exit 1";
    try {
      const hinted = await invoke(ports.bash, { command: denied, blockMs: launchBudget }, "session", undefined, "", false);
      expect(hinted).toMatchObject({ status: "failed", failure: { code: "BASH_EXIT_NONZERO" } });
      expect(JSON.stringify(hinted.modelOutput)).toContain('sandbox_permissions: \\"require_escalated\\"');
      // What the user sees is unchanged.
      expect(hinted.summary).not.toContain("sandbox_permissions");
      expect(hinted.summary).toContain("exit 1, sandboxed=true, sandbox=fake");
      for (const [command, noSandbox] of [[denied, true], ["printf 'Operation not permitted\\n'; exit 2", false], ["printf 'Operation not permitted\\n'", false]] as const) {
        expect(JSON.stringify((await invoke(ports.bash, { command, blockMs: launchBudget }, "session", undefined, "", noSandbox)).modelOutput), command).not.toContain("sandbox_permissions");
      }
      const background = await invoke(ports.bash, { command: "sleep 0.1; printf 'EPERM: operation not permitted, mkdir'; exit 255", intent: "denied later", blockMs: 0 }, "session", undefined, "", false);
      const taskId = JSON.stringify(background).match(/bash_[0-9a-f-]+/)![0];
      await vi.waitFor(() => expect(lastHost.terminals.get(taskId)?.summary).toMatch(/^Background command failed with exit code 255\. The sandbox may have blocked/), { timeout: 3_000 });
    } finally { await ports.dispose(); }
  }, commandTestTimeout);

  it("follows the admitted resource over the arguments and falls back to an explicit escalation request", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    try {
      const smuggled = await ports.bash!({ command: "printf hi", sandbox_permissions: "require_escalated", justification: "x", blockMs: launchBudget }, context("session", undefined, "", false));
      expect(smuggled.failure?.code).toBe("SANDBOX_PREPARE_FAILED");
      const { admittedResources: _, ...direct } = context();
      expect((await ports.bash!({ command: "printf hi", blockMs: launchBudget }, direct)).failure?.code).toBe("SANDBOX_PREPARE_FAILED");
      expect(await ports.bash!({ command: "printf hi", sandbox_permissions: "require_escalated", justification: "x", blockMs: launchBudget }, direct)).toMatchObject({ status: "completed" });
    } finally { await ports.dispose(); }
  });

  it("does not spawn a command after cancellation during preparation", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    const controller = new AbortController(); controller.abort();
    try {
      const result = await ports.bash!({ command: "touch should-not-exist", intent: "cancel before spawn" }, { ...context(), signal: controller.signal });
      expect(result).toMatchObject({ status: "failed", failure: { code: "TOOL_ABORTED" } });
      await expect(readFile(join(root, "should-not-exist"))).rejects.toThrow();
    } finally { await ports.dispose(); }
  });
  it.each(MODES)("runs the command below the Host's priority ($label)", async (mode) => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: mode.sandbox?.().sandbox });
    try {
      const result = await invoke(ports.bash, { command: `"${process.execPath}" -p "'nice=' + require('node:os').getPriority()"`, intent: "read priority", blockMs: launchBudget }, "session", undefined, "", mode.noSandbox);
      // A Host that already runs lower than the value keeps its own.
      expect(modelText(result)).toContain(`nice=${Math.max(getPriority(), AGENT_COMMAND_NICE)}`);
    } finally { await ports.dispose(); }
  }, commandTestTimeout);

  it.each(MODES)("cancels an active foreground process without waiting for blockMs ($label)", async (mode) => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: mode.sandbox?.().sandbox });
    const controller = new AbortController();
    const ready = join(root, "ready.txt");
    try {
      const pending = ports.bash!({ command: "printf ready > ready.txt; sleep 30", intent: "cancel foreground", blockMs: 15_000 }, { ...context("session", undefined, "", mode.noSandbox), signal: controller.signal });
      await vi.waitFor(async () => expect(await readFile(ready, "utf8")).toBe("ready"), { timeout: launchBudget });
      const started = Date.now();
      controller.abort();
      const result = await pending;
      expect(result).toMatchObject({ status: "failed", failure: { code: "TOOL_ABORTED" } });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(ports.hasRunningBackgroundTask("session")).toBe(false);
    } finally { controller.abort(); await ports.dispose(); }
  }, commandTestTimeout);
  it("runs foreground Bash, streams background output and isolates tasks by Session", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    const foreground = await invoke(ports.bash, { command: "printf hello", intent: "verify output", blockMs: 5_000 });
    expect(foreground).toMatchObject({ status: "completed" }); expect(JSON.stringify(foreground)).toContain("hello");
    const background = await invoke(ports.bash, { command: "printf ready; sleep 30", intent: "verify background", blockMs: 0 });
    const taskId = JSON.stringify(background).match(/bash_[0-9a-f-]+/)?.[0]; expect(taskId).toBeTruthy();
    expect(background.detail).toEqual([{ label: "background-task", value: { taskId, status: "running" } }, { label: "environment", value: { sandboxed: false } }, { label: "actspace.context.trace", value: { kind: "trace", path: join(tmpRoot, "sessions", "session", "bash-log", `${taskId}.log`), description: "Background Bash log: verify background" } }]);
    expect(ports.hasRunningBackgroundTask("session")).toBe(true);
    expect(ports.hasRunningBackgroundTask("other-session")).toBe(false);
    const source = lastHost.sources.get(taskId!)!;
    expect(source).toMatchObject({ kind: "bash", sessionId: "session", callId: "call", description: "verify background" });
    await vi.waitFor(async () => {
      const output = await source.output();
      expect(output.text).toContain("ready");
      expect(output.outputPath).toMatch(/\.log$/);
    }, { timeout: 3_000, interval: 20 });
    await ports.dispose?.();
    await vi.waitFor(() => expect(lastHost.terminals.get(taskId!)).toMatchObject({ status: "stopped" }));
  });
  it("accepts a cwd whose name merely starts with two dots and rejects one that leaves the workspace", async () => {
    const outer = await workspace(); const root = join(outer, "workspace"); await mkdir(join(root, "..data"), { recursive: true }); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    try {
      const inside = await invoke(ports.bash, { command: "pwd", cwd: "..data", intent: "verify cwd", blockMs: 5_000 });
      expect(inside).toMatchObject({ status: "completed" }); expect(JSON.stringify(inside)).toContain("workspace/..data");
      const outside = await invoke(ports.bash, { command: "pwd", cwd: "..", intent: "verify cwd", blockMs: 5_000 });
      expect(outside).toMatchObject({ status: "failed", failure: { code: "WORKSPACE_BOUNDARY_DENIED" } });
    } finally { await ports.dispose(); }
  });
  it("keeps large foreground Bash output out of the model surface and exposes an artifact", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    const result = await invoke(ports.bash, { command: "node -e \"process.stdout.write('x'.repeat(9000))\"", intent: "verify bounded output", blockMs: 5_000 });
    expect(result).toMatchObject({ status: "completed", artifacts: [{ artifactId: "artifact", mediaType: "text/plain" }] });
    expect(JSON.stringify(result.modelOutput).length).toBeLessThan(10_000);
    await ports.dispose?.();
  });
  it("reports a finished background command to the Host registry", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    const background = await invoke(ports.bash, { command: "sleep 0.1; printf 'done token-abcdefgh'; exit 3", intent: "exit later", blockMs: 0 });
    const taskId = JSON.stringify(background).match(/bash_[0-9a-f-]+/)![0];
    expect(JSON.stringify(background)).toContain("task_output");
    await vi.waitFor(() => expect(lastHost.terminals.get(taskId)).toMatchObject({ status: "failed", exitCode: 3, summary: "Background command failed with exit code 3." }), { timeout: 3_000 });
    expect(lastHost.terminals.get(taskId)!.body).toContain("done");
    await ports.dispose();
  });
  it("validates Bash output subscriptions before spawn and routes output matches through the Host", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    await expect(invoke(ports.bash, { command: "printf invalid > should-not-exist", intent: "must not start", blockMs: 0, notifyOnOutput: { pattern: "[", reason: "invalid regex" } })).resolves.toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENTS" } });
    await expect(readFile(join(root, "should-not-exist"), "utf8")).rejects.toThrow();

    const background = await invoke(ports.bash, { command: "printf 'READY token-abcdefgh\\n'; sleep 30", intent: "verify notifications", blockMs: 0, notifyOnOutput: { pattern: "READY", reason: "service ready", debounceMs: 5_000 } });
    expect(JSON.stringify(background)).toContain("bash_");
    await waitFor(() => lastHost.matches.length > 0, 5_000);
    expect(lastHost.matches[0].summary).toContain("service ready");
    expect(JSON.stringify(lastHost.matches)).toContain("[REDACTED]");
    expect(JSON.stringify(lastHost.matches)).not.toContain("token-abcdefgh");
    await ports.dispose?.();
  });
  it("reports a match found before the command went to the background, and only lines that match", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    try {
      const background = await invoke(ports.bash, { command: "printf 'starting\\nlistening on 8080\\nidle\\n'; sleep 30", intent: "match while waiting", blockMs: 500, notifyOnOutput: { pattern: "^listening on \\d+$", reason: "port open" } });
      expect(background.summary).toContain("block_timeout");
      await waitFor(() => lastHost.matches.length > 0, 5_000);
      expect(lastHost.matches).toEqual([{ taskId: JSON.stringify(background).match(/bash_[0-9a-f-]+/)![0], summary: "Background command output matched the subscription (port open).", line: "listening on 8080" }]);
      expect(lastHost.stops).toEqual([]);
    } finally { await ports.dispose(); }
  });
  it("drops an output subscription whose pattern takes too long, without stalling this thread, and tells the Host once", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, subscriptionMatchTimeoutMs: 300 });
    // The longest stretch during which this thread could not run a timer.
    let longestStall = 0; let last = performance.now();
    const beat = setInterval(() => { const now = performance.now(); longestStall = Math.max(longestStall, now - last); last = now; }, 10);
    try {
      // (a+)+$ against 30 a's and a "!" backtracks for more than ten seconds. The later "aaa" line would match at once.
      const background = await invoke(ports.bash, { command: `printf '${"a".repeat(30)}!\\n'; sleep 1; printf 'aaa\\n'; sleep 30`, intent: "slow pattern", blockMs: 0, notifyOnOutput: { pattern: "(a+)+$", reason: "never ready" } });
      const taskId = JSON.stringify(background).match(/bash_[0-9a-f-]+/)![0];
      await waitFor(() => lastHost.stops.length > 0, 5_000);
      expect(longestStall).toBeLessThan(1_000);
      await vi.waitFor(async () => expect(await readFile(lastHost.sources.get(taskId)!.bash!.outputPath, "utf8")).toContain("\naaa\n"), { timeout: 5_000 });
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(lastHost.stops).toEqual([{ taskId, summary: expect.stringMatching(/never ready.*could not be matched in time.*still running/) }]);
      expect(lastHost.matches).toEqual([]);
      expect(ports.hasRunningBackgroundTask("session")).toBe(true);
    } finally { clearInterval(beat); await ports.dispose(); }
  });
  it("deletes a foreground log once the result exists and keeps long output as an artifact", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const dataRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, dataRoot });
    const logs = join(dataRoot, "sessions", "session", "bash-log");
    try {
      expect(await invoke(ports.bash, { command: "printf short", intent: "short", blockMs: 5_000 })).toMatchObject({ status: "completed" });
      expect(await invoke(ports.bash, { command: "printf nope; exit 4", intent: "failing", blockMs: 5_000 })).toMatchObject({ status: "failed" });
      const long = await invoke(ports.bash, { command: "node -e \"process.stdout.write('x'.repeat(9000))\"", intent: "long", blockMs: 5_000 });
      expect(long).toMatchObject({ status: "completed", artifacts: [{ mediaType: "text/plain" }] });
      const controller = new AbortController(); controller.abort();
      expect(await ports.bash!({ command: "printf never", intent: "cancelled" }, { ...context(), signal: controller.signal })).toMatchObject({ failure: { code: "TOOL_ABORTED" } });
      expect(await readdir(logs)).toEqual([]);
    } finally { await ports.dispose(); }
  });

  it("creates a per-Session scripts directory under the canonical scratch root and exports it as ACTSPACE_SCRATCH", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    try {
      expect(ports.scratchRoot).toBe(await realpath(ports.scratchRoot));
      expect(ports.scratchRoot).toBe(await realpath(tmpRoot));
      const result = await invoke(ports.bash, { command: "printf '%s|%s' \"$ACTSPACE_SCRATCH\" \"$TMPDIR\"", intent: "scratch env", blockMs: 5_000 }, "session-a");
      const expected = join(ports.scratchRoot, "scripts", "session-a");
      expect(result.status).toBe("completed");
      // Git Bash on Windows rewrites TMPDIR to its POSIX form (/c/Users/...); ACTSPACE_SCRATCH stays native.
      const tmpdir = process.platform === "win32"
        ? expected.replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll("\\", "/")
        : expected;
      expect(modelText(result)).toContain(expected + "|" + tmpdir);
      expect(existsSync(expected)).toBe(true);
    } finally { await ports.dispose(); }
    expect(existsSync(join(ports.scratchRoot, "scripts", "session-a"))).toBe(true);
  });

  it("runs a Session that shares another's scratch directory with the owner's ACTSPACE_SCRATCH", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, scratchOwner: sessionId => sessionId === "fork" ? "parent" : sessionId });
    try {
      const result = await invoke(ports.bash, { command: "printf '%s' \"$ACTSPACE_SCRATCH\"", intent: "scratch env", blockMs: 5_000 }, "fork");
      expect(modelText(result)).toContain(join(ports.scratchRoot, "scripts", "parent"));
      expect(existsSync(join(ports.scratchRoot, "scripts", "fork"))).toBe(false);
    } finally { await ports.dispose(); }
  });

  it("puts the bundled Python shim in front of PATH and exports ACTSPACE_PYTHON / ACTSPACE_PYTHON_EXT only when the layer is installed", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const shimDirectory = join(await workspace(), "shim");
    await mkdir(shimDirectory);
    await writeFile(join(shimDirectory, "actspace-python"), "#!/bin/sh\nprintf 'shim %s' \"$*\"\n", { mode: 0o755 });
    let extension: string | undefined;
    const python = { version: "3.12.16", shimDirectory, shim: join(shimDirectory, "actspace-python"), corePackages: ["openpyxl"], extensionPackages: ["numpy"], extensionSitePackages: () => extension };
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, python });
    try {
      expect(ports.python).toBe(python);
      const first = await invoke(ports.bash, { command: "actspace-python -c 'x'; printf ' py=%s ext=%s' \"$ACTSPACE_PYTHON\" \"${ACTSPACE_PYTHON_EXT-unset}\"", intent: "python env", blockMs: 5_000 }, "session-a");
      expect(first.status).toBe("completed");
      const firstText = modelText(first);
      expect(firstText).toContain("shim -c x");
      expect(firstText).toContain(`py=${python.shim} ext=unset`);
      extension = "/data/runtime/python-ext/abc/site-packages";
      const second = await invoke(ports.bash, { command: "printf 'ext=%s' \"$ACTSPACE_PYTHON_EXT\"", intent: "python ext", blockMs: 5_000 }, "session-a");
      expect(modelText(second)).toContain(`ext=${extension}`);
    } finally { await ports.dispose(); }
  }, commandTestTimeout);

  it("retains the Session background log and script directory after dispose", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const dataRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, dataRoot });
    const background = await invoke(ports.bash, { command: "printf ready; sleep 30", intent: "keep log", blockMs: 0 }, "child-session");
    const taskId = JSON.stringify(background).match(/bash_[0-9a-f-]+/)![0];
    const logPath = join(dataRoot, "sessions", "child-session", "bash-log", `${taskId}.log`);
    expect(modelText(background)).toContain(`output_path: ${logPath}`);
    expect(background.detail).toContainEqual({ label: "actspace.context.trace", value: { kind: "trace", path: logPath, description: "Background Bash log: keep log" } });
    expect(lastHost.sources.get(taskId)!.bash).toMatchObject({ outputPath: logPath });
    await vi.waitFor(async () => expect(await readFile(logPath, "utf8")).toBe("ready"), { timeout: launchBudget });
    await ports.dispose();
    expect(await readFile(logPath, "utf8")).toBe("ready");
    expect(existsSync(join(tmpRoot, "scripts", "child-session"))).toBe(true);
  }, commandTestTimeout);

  it("allows five running background tasks per Session", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot });
    // Keep all slots occupied until the sixth request returns. Let each Bash
    // exit on its own so teardown cannot race Git Bash spawning sleep.
    const wait = "while [[ ! -f release && $SECONDS -lt 30 ]]; do sleep 0.1; done";
    try {
      for (let index = 0; index < 5; index += 1) {
        const task = await invoke(ports.bash, { command: wait + " # " + index, intent: "fill", blockMs: 0 });
        expect(task.summary).toContain("running in the background");
      }
      expect(lastHost.sources.size).toBe(5);
      expect(await invoke(ports.bash, { command: wait + " # 5", intent: "one more", blockMs: 0 })).toMatchObject({ status: "failed", failure: { code: "BASH_TASK_LIMIT", message: "Background task limit reached (5)." } });
    } finally {
      try {
        await writeFile(join(root, "release"), "");
        await Promise.all([...lastHost.sources.values()].map(source => source.done));
      } finally { await ports.dispose(); }
    }
  }, commandTestTimeout);

  it("prunes the oldest finished logs past the Session cap, never a running one, and reports each to the Host", async () => {
    const root = await workspace(); const tmpRoot = await workspace(); const dataRoot = await workspace();
    const logs = join(dataRoot, "sessions", "session", "bash-log");
    await mkdir(logs, { recursive: true });
    const old = (n: number) => `bash_0000000${n}-0000-4000-8000-000000000000`;
    // Two finished logs from an earlier process, the older one first; 600 bytes each against a 1000 byte cap.
    for (const [index, age] of [[1, 3_000], [2, 2_000]] as const) {
      await writeFile(join(logs, `${old(index)}.log`), "y".repeat(600));
      const time = new Date(Date.now() - age * 1000); await utimes(join(logs, `${old(index)}.log`), time, time);
    }
    await writeFile(join(logs, "notes.txt"), "z".repeat(5_000));
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, dataRoot, sessionLogCapBytes: 1_000 });
    try {
      // Keep the 700-byte writer live until the assertions release it. Avoid the race
      // between Git Bash starting a new sleep process and teardown killing its parent.
      const running = await invoke(ports.bash, { command: "printf '%0700d' 0; while [[ ! -f release && $SECONDS -lt 30 ]]; do sleep 0.1; done", intent: "running", blockMs: 0 });
      const runningId = JSON.stringify(running).match(/bash_[0-9a-f-]+/)![0];
      expect(lastHost.pruned).toEqual([{ sessionId: "session", taskId: old(1) }]);
      await vi.waitFor(async () => expect((await readFile(join(logs, `${runningId}.log`), "utf8")).length).toBe(700), { timeout: launchBudget });
      // A finishing task is checked again: 1300 bytes, the older finished log goes; the running one stays although it is bigger.
      const done = await invoke(ports.bash, { command: "sleep 0.1", intent: "finishes", blockMs: 0 });
      const doneId = JSON.stringify(done).match(/bash_[0-9a-f-]+/)![0];
      await vi.waitFor(() => expect(lastHost.terminals.get(doneId)?.status).toBe("completed"), { timeout: launchBudget });
      expect(lastHost.terminals.has(runningId)).toBe(false);
      expect(lastHost.pruned.map(item => item.taskId)).toEqual([old(1), old(2)]);
      expect((await readdir(logs)).sort()).toEqual([`${doneId}.log`, `${runningId}.log`, "notes.txt"].sort());
    } finally {
      await writeFile(join(root, "release"), "");
      try { await Promise.all([...lastHost.sources.values()].map(source => source.done)); }
      finally { await ports.dispose(); }
    }
  }, commandTestTimeout);

  it("runs subagent commands in the foreground and kills them at the time limit", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const subagent = (ports: ReturnType<typeof createNodeToolPorts>, args: Readonly<Record<string, RuntimeJsonValue>>) => ports.bash!(args, { ...context(), backgroundAllowed: false });
    // One limit per half, so neither depends on how fast the machine is: the short command never reaches the first, the long one always reaches the second.
    const patient = createNodeToolPorts({ workspaceRoot: root, tmpRoot, subagentTimeoutMs: 60_000 });
    try {
      // blockMs: 0 would background the command in a main Session; here it waits for the result.
      const done = await subagent(patient, { command: "sleep 0.2; printf finished", intent: "foreground", blockMs: 0 });
      expect(done.status).toBe("completed");
      expect(JSON.stringify(done.modelOutput)).toContain("finished");
      expect(lastHost.sources.size).toBe(0);
    } finally { await patient.dispose(); }
    const strict = createNodeToolPorts({ workspaceRoot: root, tmpRoot, subagentTimeoutMs: 400 });
    try {
      const slow = await subagent(strict, { command: "sleep 30", intent: "too slow", blockMs: 0 });
      expect(slow).toMatchObject({ status: "failed", failure: { code: "BASH_TIMEOUT", message: "Bash timed out after 10 minutes in a subagent and was killed." } });
      expect(lastHost.sources.size).toBe(0);
      expect(strict.hasRunningBackgroundTask("session")).toBe(false);
    } finally { await strict.dispose(); }
  });

  it("refuses redirected session directories before sandbox launch", async () => {
    const root = await workspace(); const tmpRoot = await workspace();
    const { sandbox, policies } = recordingSandbox();
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox });
    try {
      await mkdir(join(tmpRoot, "scripts"));
      await symlink(root, join(tmpRoot, "scripts", "session"), process.platform === "win32" ? "junction" : "dir");
      await expect(invoke(ports.bash, { command: "pwd" }, "session", undefined, "", false)).rejects.toThrow(/scratch/);
      expect(policies).toEqual([]);
    } finally { await ports.dispose(); }
  });

  it("reads a log from a byte offset without splitting a UTF-8 character", async () => {
    const root = await workspace(); const path = join(root, "bash_x.log");
    await writeFile(path, "ab中文cd");
    expect(await readLog(path)).toEqual({ text: "ab中文cd", logSize: 10, nextOffset: 10 });
    // Offset 3 is inside 中 (bytes 2–4): the read starts at 文.
    expect(await readLog(path, 3)).toEqual({ text: "文cd", logSize: 10, nextOffset: 10 });
    expect(await readLog(path, 10)).toEqual({ text: "", logSize: 10, nextOffset: 10 });
    expect(await readLog(path, 99)).toEqual({ text: "", logSize: 10, nextOffset: 10 });
    await writeFile(path, `${"a".repeat(32 * 1024 - 1)}中tail`);
    const first = await readLog(path, 0);
    // The 32KB window ends inside 中, so it stops before it and the next read starts there.
    expect(first).toMatchObject({ text: "a".repeat(32 * 1024 - 1), nextOffset: 32 * 1024 - 1 });
    expect(await readLog(path, first.nextOffset)).toMatchObject({ text: "中tail", nextOffset: 32 * 1024 + 6 });
  });

  it("hard-rejects broad deletion and repository metadata targets before execution", async () => {
    const root = await workspace();
    expect(getBashHardRejectReason("rm -rf /", root, root)).toContain("dangerous delete");
    expect(getBashHardRejectReason("rm -rf .git", root, root)).toContain("repository metadata");
    expect(getBashHardRejectReason("printf ok", root, root)).toBeUndefined();
  });
});
async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for asynchronous notification.");
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
}


it("stops background processes on Host close and retains session scratch", async () => {
  const root = await workspace();
  let resource: { value: unknown; dispose?: () => Promise<void> } | undefined;
  const lifetime: import("@actspace/tool-runtime").HostResourceOwner = {
    use: <T>(_key: symbol, create: () => { value: T; dispose?: () => Promise<void> }) => {
      resource ??= create();
      return resource.value as T;
    },
  };
  const background = fakeHost();
  const options = { workspaceRoot: root, tmpRoot: root, dataRoot: root, background: background.host, lifetime };
  const old = createNodeBashToolPorts(options);
  try {
    await writeFile(join(old.scratchDirectory("session"), "keep.txt"), "keep");
    await invoke(old.bash, { command: "sleep 30", intent: "survive reload", blockMs: 0 });
    await old.dispose();
    const replacement = createNodeBashToolPorts(options);
    expect(replacement.scratchRoot).toBe(old.scratchRoot);
    expect(await readFile(join(replacement.scratchDirectory("session"), "keep.txt"), "utf8")).toBe("keep");
    expect(replacement.hasRunningBackgroundTask("session")).toBe(true);
    await replacement.dispose();
    expect(replacement.hasRunningBackgroundTask("session")).toBe(true);
  } finally { await resource?.dispose?.(); }
  expect(existsSync(join(old.scratchRoot, "scripts", "session", "keep.txt"))).toBe(true);
  expect(old.hasRunningBackgroundTask("session")).toBe(false);
}, commandTestTimeout);

// The backend runs commands unchanged: these verify manager/consumer wiring, not OS isolation.
describe("heavy command queue", () => {
  /** A gate that records what Bash tells it and admits after `waitedMs`, or when `open` is called. */
  function recordingGate(waitedMs = 0, held = false) {
    const events: string[] = [];
    const pids: number[] = [];
    let open = () => {};
    const opened = held ? new Promise<void>((resolve) => { open = resolve; }) : Promise.resolve();
    const gate = {
      admit: async (command: string, signal?: AbortSignal) => {
        events.push(`admit ${command}`);
        await Promise.race([opened, new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }))]);
        return {
          waitedMs,
          started: (pid: number) => { pids.push(pid); events.push("started"); return () => { events.push("ended"); }; },
          abandoned: () => { events.push("abandoned"); },
        };
      },
    };
    return { gate, events, pids, open: () => open() };
  }
  async function ports(gate: ReturnType<typeof recordingGate>["gate"], tracked = true) {
    const root = await workspace();
    const host = fakeHost().host;
    const background = tracked ? { ...host, trackProcess: async () => async () => {} } as BackgroundTaskHost : host;
    return createNodeBashToolPorts({ workspaceRoot: root, tmpRoot: root, dataRoot: root, background, loadGate: gate });
  }

  it("reports the command's own process to the gate and tells it when the command ends", async () => {
    const { gate, events, pids } = recordingGate();
    const bash = await ports(gate);
    try {
      const result = await invoke(bash.bash, { command: "printf $$", blockMs: 5_000 });
      expect(result.status, result.summary).toBe("completed");
      expect(events).toEqual(["admit printf $$", "started", "ended"]);
      // The gate measures this pid's process tree, so it has to be the shell that ran the command.
      // Git Bash on Windows prints its own MSYS pid for `$$`, which is not the Windows pid; the queue is off there anyway.
      expect(pids).toHaveLength(1);
      if (process.platform !== "win32") expect(modelText(result)).toContain(`\n\n${pids[0]}`);
      expect(modelText(result)).not.toContain("before starting");
    } finally { await bash.dispose(); }
  }, commandTestTimeout);

  it("tells the model how long the command waited in the queue", async () => {
    const { gate } = recordingGate(42_300);
    const bash = await ports(gate);
    try {
      const finished = await invoke(bash.bash, { command: "printf done", blockMs: 5_000 });
      expect(modelText(finished)).toContain("Waited 42s before starting: other heavy commands were using the machine.");
      const background = await invoke(bash.bash, { command: "sleep 30", blockMs: 0 });
      expect(modelText(background)).toContain("running in the background");
      expect(modelText(background)).toContain("Waited 42s before starting");
    } finally { await bash.dispose(); }
  }, commandTestTimeout);

  it("does not start the command when the call is cancelled while it waits", async () => {
    const { gate, events } = recordingGate(0, true);
    const bash = await ports(gate);
    const root = await workspace();
    const marker = join(root, "ran");
    const controller = new AbortController();
    try {
      const pending = bash.bash!({ command: `touch '${marker}'`, blockMs: 5_000 }, { ...context(), signal: controller.signal });
      await vi.waitFor(() => expect(events).toEqual([`admit touch '${marker}'`]));
      controller.abort();
      expect(await pending).toMatchObject({ status: "failed", failure: { code: "TOOL_ABORTED", message: "Bash was cancelled while waiting to start." } });
      expect(existsSync(marker)).toBe(false);
    } finally { await bash.dispose(); }
  }, commandTestTimeout);

  it("does not start a waiting command after the tools are unloaded", async () => {
    const { gate, events } = recordingGate(0, true);
    const bash = await ports(gate);
    const marker = join(await workspace(), "ran");
    const pending = invoke(bash.bash, { command: `touch '${marker}'`, blockMs: 5_000 });
    await vi.waitFor(() => expect(events).toHaveLength(1));

    await bash.dispose();
    expect(await pending).toMatchObject({ status: "failed", failure: { code: "TOOL_ABORTED" } });
    expect(existsSync(marker)).toBe(false);
  }, commandTestTimeout);

  it("gives the place back when the process cannot be followed", async () => {
    const { gate, events } = recordingGate();
    const bash = await ports(gate, false);
    try {
      expect(await invoke(bash.bash, { command: "printf plain", blockMs: 5_000 })).toMatchObject({ status: "completed" });
      expect(events).toEqual(["admit printf plain", "abandoned"]);
    } finally { await bash.dispose(); }
  }, commandTestTimeout);
});

describe("Linux guard result propagation", () => {
  function linuxSandbox() {
    const sandbox = createSandboxService({ host: { ...createNodeSandboxHostPort(), platform: "linux" } });
    sandbox.register({ id: "guard-test", priority: 1,
      probe: async () => ({ available: true, version: "test", capabilities: Object.fromEntries(SANDBOX_CAPABILITIES.map(key => [key, key === "filesystem.write-deny" ? "unsupported" : "full"])) as never }),
      prepare: async policy => ({ spawn: { command: policy.argv[0], args: policy.argv.slice(1), cwd: policy.cwd, env: policy.env }, dispose: async () => undefined }),
    });
    return sandbox;
  }
  it.each([false, true])("restores before delivering the result (background=%s), with paths in output and logs", async background => {
    const root = await realpath(await workspace()); const tmpRoot = await workspace();
    await mkdir(join(root, ".git/hooks"), { recursive: true }); await writeFile(join(root, ".git/config"), "original");
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: linuxSandbox() });
    try {
      const result = await invoke(ports.bash, { command: "sleep 0.1; printf changed > .git/config; printf hook > .git/hooks/new", intent: "guard test", blockMs: background ? 0 : launchBudget }, "session", undefined, "", false);
      let output = modelText(result);
      if (background) {
        const source = [...lastHost.sources.values()][0]; const terminal = await source.done;
        expect(terminal.status).toBe("completed"); expect(terminal.exitCode).toBe(0);
        output = terminal.body ?? "";
        expect((await source.output()).text).toContain("; restored.");
      } else expect(result.status).toBe("completed");
      expect(output).toContain("; restored."); expect(output).toContain(`Command modified ${join(root, ".git/config")}; restored.`); expect(output).toContain(join(root, ".git/hooks/new"));
      expect(await readFile(join(root, ".git/config"), "utf8")).toBe("original"); expect(existsSync(join(root, ".git/hooks/new"))).toBe(false);
    } finally { await ports.dispose(); }
  }, commandTestTimeout);

  it.each([false, true])("maps restore failure to failed and preserves exit 0 (background=%s)", async background => {
    const root = await realpath(await workspace()); const tmpRoot = await workspace(); const outside = await workspace();
    await mkdir(join(root, ".git")); await writeFile(join(root, ".git/config"), "original");
    const ports = createNodeToolPorts({ workspaceRoot: root, tmpRoot, sandbox: linuxSandbox() });
    try {
      // Git Bash ln -s may copy files instead of creating a reparse point. Use
      // Node to replace the parent with a genuine directory link on every OS.
      await writeFile(join(root, "replace-parent.cjs"), [
        'const fs = require("node:fs");',
        'fs.renameSync(".git", "saved-git");',
        'fs.symlinkSync(' + JSON.stringify(outside) + ', ".git", process.platform === "win32" ? "junction" : "dir");',
      ].join("\n"));
      const command = "sleep 0.1; node replace-parent.cjs";
      const result = await invoke(ports.bash, { command, intent: "guard failure", blockMs: background ? 0 : launchBudget }, "session", undefined, "", false);
      if (background) {
        const source = [...lastHost.sources.values()][0]; const terminal = await source.done;
        expect(terminal.status).toBe("failed"); expect(terminal.exitCode).toBe(0);
        expect(terminal.body).toContain(`Command modified ${join(root, ".git/config")}; restore failed:`); expect(terminal.summary).toContain(join(root, ".git/config"));
        expect((await source.output()).text).toContain("; restore failed:");
      } else {
        expect(result.status).toBe("failed"); expect(JSON.stringify(result)).toContain("SANDBOX_RESTORE_FAILED"); expect(result.summary).toContain("exit 0"); expect(result.summary).toContain(join(root, ".git/config"));
      }
    } finally { await ports.dispose(); }
  }, commandTestTimeout);
});


it("puts the registered background hint into Bash model output", async () => {
  const { ContextTextRegistry } = await import("@actspace/context-texts");
  const { TEXTS, resolveText } = await import("../texts.js");
  const texts = new ContextTextRegistry();
  for (const entry of TEXTS) texts.register(entry);
  const id = TEXTS[0].id;
  const ports = createNodeToolPorts({ workspaceRoot: await workspace(), tmpRoot: await workspace(), getText: (key, vars) => texts.get(key, vars) });
  try {
    const original = JSON.stringify((await invoke(ports.bash, { command: "sleep 30", intent: "text fixture", blockMs: 0 })).modelOutput);
    expect(original).toContain(resolveText(id));
    texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Shell override" }] }]);
    const changed = JSON.stringify((await invoke(ports.bash, { command: "sleep 30", intent: "text fixture", blockMs: 0 })).modelOutput);
    expect(changed).toContain("Shell override");
    expect(changed).not.toContain(resolveText(id));
  } finally { await ports.dispose(); }
}, commandTestTimeout);
