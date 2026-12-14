import { mkdir, realpath, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { BackgroundTaskHost } from "@actspace/background-tasks";
import { createNodeSandboxHostPort, createSandboxService, type SandboxExecution, type SandboxService } from "@actspace/sandbox";
import { toolChildEnv } from "@actspace/shared";
import { CONTEXT_TRACE_DETAIL_LABEL } from "@actspace/shared/runtime-v2";
import type { ProcessHostGrant, ToolBodyResult, ToolExecutionContext, ToolExecutor } from "@actspace/tool-runtime";
import { argv, type PowerShell, unchanged } from "./interpreter.js";
import { monitor, type Subscription } from "./monitor.js";
import { failed, foreground, logPath, openOutput, pruneLogs, readLog } from "./output.js";
import { type Args, digest, workingDirectory } from "./permission.js";

type Options = {
  grant: ProcessHostGrant;
  dataRoot: string;
  shell: PowerShell;
  sandbox?: SandboxService;
  background?: BackgroundTaskHost;
  subagentTimeoutMs?: number;
};

function environment(scratch: string, python: ProcessHostGrant["python"]) {
  const env: NodeJS.ProcessEnv = { ...toolChildEnv(process.env), ACTSPACE_SCRATCH: scratch };
  if (python) {
    const key = Object.keys(env).find(k => k.toUpperCase() === "PATH") ?? "PATH";
    env[key] = [python.shimDirectory, env[key]].filter(Boolean).join(delimiter);
    env.ACTSPACE_PYTHON = python.shim;
    const extension = python.extensionSitePackages?.();
    if (extension) env.ACTSPACE_PYTHON_EXT = extension;
  }
  return env;
}

export function createPowerShellExecutor(options: Options) {
  const { grant, background, shell, dataRoot, sandbox } = options;
  // With no sandbox plugin, only an explicit "none" admission can reach this runner.
  const runner = sandbox ?? createSandboxService({ host: createNodeSandboxHostPort({ dataRoot }) });
  const owned = new Map<string, SandboxExecution>();
  const pending = new Set<Promise<unknown>>();
  const fallbackRoot = join(grant.tmpRoot, "pwsh", randomUUID());
  let closed = false;

  async function execute(args: Args, context: ToolExecutionContext): Promise<ToolBodyResult> {
    if (closed || context.signal.aborted) return failed("TOOL_ABORTED", "PowerShell cancelled before startup.");
    const approved = context.admittedResources?.[0];
    if (approved?.kind !== "process" || approved.noSandbox === undefined ||
        approved.commandDigest !== digest(shell, args, approved.cwd, approved.noSandbox)) {
      return failed("PWSH_ADMISSION_CHANGED", "The PowerShell launch no longer matches its approval.");
    }
    if (!approved.noSandbox && !sandbox) return failed("SANDBOX_PREPARE_FAILED", "The selected sandbox is unavailable.");
    const subscription = args.notifyOnOutput as Subscription | undefined;
    if (subscription) {
      try { new RegExp(subscription.pattern); }
      catch { return failed("INVALID_ARGUMENTS", "notifyOnOutput.pattern must be a valid regular expression."); }
    }
    const session = context.sessionId;
    const log = logPath(dataRoot, session);
    const directory = grant.scratch?.directory(session) ?? join(fallbackRoot, "scripts", session);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const scratchDir = await realpath(grant.scratch?.root ?? fallbackRoot);
    // Grant the session directory only. The system temp root can also contain other
    // sessions or a portable Host's private data directory.
    const sessionScratch = await realpath(directory);
    const readWrite = approved.noSandbox ? undefined : [approved.workspaceRoot!, sessionScratch];
    const output = await openOutput(log);
    let keep = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watcher: ReturnType<typeof monitor> | undefined;
    let run: SandboxExecution | undefined;
    const cancel = () => run?.terminate();
    try {
      const current = await workingDirectory(context.workspaceRoot, args);
      if (!current || current.cwd !== approved.cwd || current.workspaceRoot !== approved.workspaceRoot) {
        return failed("WORKSPACE_BOUNDARY_DENIED", "PowerShell cwd changed after admission.");
      }
      if (!await unchanged(shell)) return failed("PWSH_INTERPRETER_CHANGED", "PowerShell changed after discovery. Reload the plugin.");
      if (background && background.runningCount(session, "bash") + background.runningCount(session, "pwsh") >= 5) {
        return failed("PWSH_TASK_LIMIT", "The Session already has five background commands.");
      }
      if (closed || context.signal.aborted) return failed("TOOL_ABORTED", "PowerShell cancelled before startup.");
      const foregroundOnly = context.backgroundAllowed === false || !background;
      if (subscription && background && !foregroundOnly) watcher = monitor(subscription, log.taskId, background);
      run = runner.run({
        purpose: "tool", tool: "pwsh", isolation: approved.noSandbox ? "none" : "sandboxed",
        cwd: current.cwd, argv: argv(shell, String(args.command)), scratchDir,
        env: { ...environment(sessionScratch, grant.python),
          ...readWrite && { TEMP: sessionScratch, TMP: sessionScratch, TMPDIR: sessionScratch } },
        ...(readWrite && { filesystem: { readWrite } }),
        timeoutMs: foregroundOnly ? options.subagentTimeoutMs ?? 600_000 : 1_800_000,
        beforeStart: background?.trackProcess ? pid => background.trackProcess!(session, log.taskId, pid) : undefined,
      });
      owned.set(log.taskId, run);
      context.signal.addEventListener("abort", cancel, { once: true });
      const done = output.record(run, text => watcher?.push(text)).finally(() => {
        watcher?.close();
        owned.delete(log.taskId);
        pending.delete(done);
      });
      pending.add(done);
      const blockMs = typeof args.blockMs === "number" ? args.blockMs : 30_000;
      const result = foregroundOnly ? await done : await Promise.race([
        done, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), blockMs); }),
      ]);
      if (result) return await foreground(result, log.path, context);
      if (!background || closed || context.signal.aborted) {
        cancel();
        return await foreground(await done, log.path, context);
      }
      const sandboxed = !approved.noSandbox;
      const { taskId, path: outputPath } = log;
      const terminal = done.then(async result => {
        await pruneLogs(log.directory, session, background, owned).catch(error => console.warn("[tool-pwsh] log pruning failed", error));
        return result.terminal;
      });
      try {
        await background.register({
          taskId, sessionId: session, callId: context.callId, kind: "pwsh", description: String(args.intent),
          pwsh: { command: String(args.command), cwd: current.cwd, sandboxed, outputPath },
          output: options => readLog(outputPath, options?.since),
          done: terminal, stop: async () => { cancel(); await terminal; },
        });
      } catch (error) {
        cancel();
        await terminal;
        throw error;
      }
      keep = true;
      watcher?.attach();
      const summary = "PowerShell task " + taskId + " is running in the background.";
      return {
        status: "completed", summary,
        modelOutput: [{ type: "text", text: summary + "\nRead incremental output with task_output and stop with task_stop." }],
        detail: [
          { label: "background-task", value: { taskId, status: "running" } },
          { label: "environment", value: { sandboxed } },
          { label: CONTEXT_TRACE_DETAIL_LABEL, value: { kind: "trace", path: outputPath, description: "PowerShell output" } },
        ],
      };
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener("abort", cancel);
      if (!keep) {
        watcher?.close();
        await output.close();
        await rm(log.path, { force: true });
      }
    }
  }

  return {
    execute,
    forceTerminate() { for (const run of owned.values()) run.forceTerminate(); },
    async dispose() {
      closed = true;
      for (const run of owned.values()) run.terminate();
      await Promise.allSettled([...pending]);
      if (!grant.scratch) await rm(fallbackRoot, { recursive: true, force: true });
    },
  } satisfies ToolExecutor & { forceTerminate(): void; dispose(): Promise<void> };
}
