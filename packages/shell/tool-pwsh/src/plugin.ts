import { BACKGROUND_TASK_HOST_PORT } from "@actspace/background-tasks";
import { ACTSPACE_SERVICE_DEFINITIONS, ACTSPACE_SERVICE_IDS, bindServiceType, getService, provideService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { SANDBOX_SERVICE, type SandboxService } from "@actspace/sandbox/types";
import { PROCESS_HOST_PORT, TOOL_RUNTIME_SERVICE, ToolRuntimeError, type ToolDefinition, type ToolExecutor, type ToolRuntimeContract } from "@actspace/tool-runtime";
import { createPowerShellExecutor } from "./execution.js";
import { discoverPowerShell, PowerShellProbeError, type PowerShell } from "./interpreter.js";
import { PWSH_TOOLS_PLUGIN_ID } from "./manifest.js";
import { failed } from "./output.js";
import { permissionContract, PWSH_AUDIENCE } from "./permission.js";

const notInstalled = "PowerShell is unavailable. On Windows, install PowerShell 7 or enable Windows PowerShell 5.1.";
const unloaded = "PowerShell is unavailable: the pwsh tool was unloaded while PowerShell was starting.";
/** How long an answer that selected no interpreter stands before a call starts another probe. */
const PROBE_COOLDOWN_MS = 60_000;
export const PWSH_SESSION_HOST_VIEW = serviceView<{ readonly dataRoot?: string }>(ACTSPACE_SERVICE_IDS.hostSession);

function definition(): ToolDefinition {
  return {
    abiVersion: 2, definitionVersion: 1, pluginId: PWSH_TOOLS_PLUGIN_ID, name: "pwsh",
    modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: ["/command"], resultSchemaVersion: 1,
    effects: [{ capabilityId: "process", mode: "execute", resourceScope: "workspace" }],
    description: "Run one non-interactive PowerShell command on Windows without a profile. Use PowerShell syntax and the dedicated file tools for file operations. Large results include an output artifact. Use task_output to read background output. In AppContainer, only exit 0 writes back new and modified files. Deletions and renames are not synchronized. Generated paths such as node_modules, dist and coverage are skipped.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["command", "intent"],
      properties: {
        command: { type: "string", minLength: 1, maxLength: 15_000 },
        intent: { type: "string", minLength: 1, maxLength: 120 },
        cwd: { type: "string", minLength: 1, description: "Working directory within the workspace." },
        blockMs: { type: "integer", minimum: 0, maximum: 600_000, default: 30_000, description: "Milliseconds to wait for the command. If it finishes in time, its output is returned by this call; otherwise it keeps running as a background task and you are notified when it ends. Set it long enough for tests, builds and type checks to finish (up to 600000). Use 0 only for a command that is meant to keep running, such as a dev server." },
        sandbox_permissions: { type: "string", enum: ["require_escalated"], description: "Ask to run this command once outside the sandbox. Requires justification." },
        justification: { type: "string", minLength: 1, maxLength: 200 },
        notifyOnOutput: {
          type: "object", additionalProperties: false, required: ["pattern", "reason"],
          properties: {
            pattern: { type: "string", minLength: 1, maxLength: 500 },
            reason: { type: "string", minLength: 1, maxLength: 80 },
            debounceMs: { type: "integer", minimum: 5_000, default: 5_000 },
          },
        },
      },
    },
  };
}

export const TOOL_DEFINITIONS = [{ localName: "pwsh", definition: definition() }] as const;

type Registration = {
  readonly name: "pwsh";
  readonly localName: "pwsh";
  readonly handle: ReturnType<ToolRuntimeContract["register"]>;
};

export type PwshToolsService = {
  readonly registrations: readonly Registration[];
  readonly definitions: readonly { readonly localName: "pwsh"; readonly definition: ToolDefinition }[];
};

export const PWSH_TOOLS_SERVICE = bindServiceType<PwshToolsService>(ACTSPACE_SERVICE_DEFINITIONS.pwshTools);

/** What a probe found: the interpreter every later call runs with, or why there is none. */
export type Interpreter =
  | { readonly shell: PowerShell; readonly executor: ToolExecutor }
  | { readonly unavailable: string };

export type InterpreterProbe = {
  /** Waits for the probe. Starts one when none has run, or when the last one selected nothing a minute ago. */
  check(): Promise<Interpreter>;
  /**
   * What the latest finished probe found, or the first one once it finishes. Never starts a later probe, so
   * the resources of a call and the decision about them come from the same answer.
   */
  known(): Promise<Interpreter>;
};

/**
 * Shares one probe between the calls that wait for it. A selected interpreter is kept for as long as the plugin
 * is mounted, because approvals are bound to it. Any other answer stands for a minute after its probe ended.
 */
export function interpreterProbe(discover: () => Promise<Interpreter>): InterpreterProbe {
  let latest: { readonly result: Promise<Interpreter>; retryAt: number } | undefined;
  let finished: Promise<Interpreter> | undefined;
  const check = () => {
    if (latest && Date.now() < latest.retryAt) return latest.result;
    const probe = { result: Promise.resolve().then(discover), retryAt: Infinity };
    latest = probe;
    // The minute starts when the probe ends, never while it runs.
    const end = (selected: boolean) => {
      finished = probe.result;
      if (!selected) probe.retryAt = Date.now() + PROBE_COOLDOWN_MS;
    };
    probe.result.then(found => end("shell" in found), () => end(false));
    return probe.result;
  };
  return { check, known: () => finished ?? check() };
}

/** Waits for the probe unless the call is cancelled first. The probe goes on: the calls that follow use what it finds. */
function unlessCancelled<T>(probe: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return probe;
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new ToolRuntimeError({ code: "TOOL_ABORTED", message: "The call was cancelled while PowerShell was starting.", retryable: true, phase: "guard" }));
    signal.addEventListener("abort", cancel, { once: true });
    probe.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

export function registerTools(runtime: ToolRuntimeContract, interpreter: InterpreterProbe, sandbox?: SandboxService, visible = true): readonly Registration[] {
  const handle = runtime.register({
    definition: TOOL_DEFINITIONS[0].definition,
    visible: () => visible,
    permission: {
      grantAudience: PWSH_AUDIENCE,
      async extractResources(args, context) {
        const found = await unlessCancelled(interpreter.check(), context.signal);
        return "shell" in found ? permissionContract(found.shell, sandbox).extractResources(args, context) : [];
      },
      async evaluate(args, resources, context) {
        const found = await interpreter.known();
        return "shell" in found ? permissionContract(found.shell, sandbox).evaluate(args, resources, context)
          : { kind: "deny", code: "CAPABILITY_UNAVAILABLE", reason: found.unavailable };
      },
    },
    executor: {
      async execute(args, context) {
        const found = await interpreter.known();
        return "shell" in found ? found.executor.execute(args, context) : failed("CAPABILITY_UNAVAILABLE", found.unavailable);
      },
    },
  });
  return [{ name: "pwsh", localName: "pwsh", handle }];
}

export async function apply(ctx: CordisContext): Promise<void> {
  const runtime = getService(ctx, TOOL_RUNTIME_SERVICE);
  const dataRoot = getService(ctx, PWSH_SESSION_HOST_VIEW)?.dataRoot;
  if (!runtime || !dataRoot || !ctx.effect) throw new Error("pwsh-tools requires tools.runtime, actspace.host.session and lifecycle effects.");
  const grant = getService(ctx, PROCESS_HOST_PORT);
  const sandbox = getService(ctx, SANDBOX_SERVICE);
  const background = getService(ctx, BACKGROUND_TASK_HOST_PORT);
  let executor: ReturnType<typeof createPowerShellExecutor> | undefined;
  // Aborted at unmount. A PowerShell that is still starting is stopped then, so neither the unmount nor the
  // Host's exit waits for it.
  const unmount = new AbortController();
  const interpreter = interpreterProbe(async () => {
    if (!grant) return { unavailable: notInstalled };
    let shell: PowerShell | undefined;
    try { shell = await discoverPowerShell(process.platform, process.env, undefined, unmount.signal); }
    catch (error) {
      if (!(error instanceof PowerShellProbeError)) throw error;
      // A PowerShell is installed and failed its check, so the install hint would mislead.
      if (!unmount.signal.aborted) return { unavailable: `PowerShell is unavailable: ${error.message} Try again in a minute.` };
    }
    // Unmounted while PowerShell was starting, which stopped the probe: what it found says nothing about this
    // machine. An executor made now would never be disposed, and the call that waited would ask for approval
    // of a command that cannot run.
    if (unmount.signal.aborted) return { unavailable: unloaded };
    if (!shell) return { unavailable: notInstalled };
    executor = createPowerShellExecutor({ grant, dataRoot, shell, sandbox, background });
    return { shell, executor };
  });
  // Reading the version starts PowerShell, which takes seconds on a cold machine. The mount does not wait for
  // it, and starts it now so that the first command rarely has to.
  void interpreter.check();
  // The Windows tool surface depends on the Host grant, not on what the probe finds.
  const visible = process.platform === "win32" && !!grant;
  const registrations = registerTools(runtime, interpreter, sandbox, visible);
  // There is no executor until the probe answers, so the Host gets a control that looks it up when used.
  if (visible) grant?.onProcesses?.({ forceTerminate: () => executor?.forceTerminate() });
  provideService(ctx, PWSH_TOOLS_SERVICE, Object.freeze({ registrations, definitions: visible ? TOOL_DEFINITIONS : [] }));
  ctx.effect(() => async () => {
    unmount.abort();
    for (const item of registrations) item.handle.beginDrain();
    await executor?.dispose();
    for (const item of registrations) await item.handle.dispose();
  }, "pwsh-tools");
}
