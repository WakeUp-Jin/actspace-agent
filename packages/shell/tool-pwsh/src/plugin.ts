import { BACKGROUND_TASK_HOST_PORT } from "@actspace/background-tasks";
import { ACTSPACE_SERVICE_DEFINITIONS, ACTSPACE_SERVICE_IDS, bindServiceType, getService, provideService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { SANDBOX_SERVICE, type SandboxService } from "@actspace/sandbox/types";
import { HOST_WRITABLE_ROOTS_SERVICE, PROCESS_HOST_PORT, TOOL_RUNTIME_SERVICE, type ToolDefinition, type ToolExecutor, type ToolRuntimeContract } from "@actspace/tool-runtime";
import { createPowerShellExecutor } from "./execution.js";
import { discoverPowerShell, type PowerShell } from "./interpreter.js";
import { PWSH_TOOLS_PLUGIN_ID } from "./manifest.js";
import { failed } from "./output.js";
import { permissionContract } from "./permission.js";

const unavailable = "PowerShell is unavailable. On Windows, install PowerShell 7 or enable Windows PowerShell 5.1.";
export const PWSH_SESSION_HOST_VIEW = serviceView<{ readonly dataRoot?: string }>(ACTSPACE_SERVICE_IDS.hostSession);

function definition(shell?: PowerShell): ToolDefinition {
  return {
    abiVersion: 2, definitionVersion: 1, pluginId: PWSH_TOOLS_PLUGIN_ID, name: "pwsh",
    modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: ["/command"], resultSchemaVersion: 1,
    effects: [{ capabilityId: "process", mode: "execute", resourceScope: "workspace" }],
    description: shell
      ? "Run one non-interactive PowerShell " + shell.version + " command on Windows without a profile. Use PowerShell syntax and the dedicated file tools for file operations. Large results include an output artifact. Use task_output to read background output. In AppContainer, only exit 0 writes back new and modified files. Deletions and renames are not synchronized. Generated paths such as node_modules, dist and coverage are skipped."
      : unavailable,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["command", "intent"],
      properties: {
        command: { type: "string", minLength: 1, maxLength: 15_000 },
        intent: { type: "string", minLength: 1, maxLength: 120 },
        cwd: { type: "string", minLength: 1, description: "Working directory within the workspace." },
        blockMs: { type: "integer", minimum: 0, maximum: 600_000, default: 30_000 },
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
  readonly interpreter?: PowerShell;
  readonly unavailableReason?: string;
};

export const PWSH_TOOLS_SERVICE = bindServiceType<PwshToolsService>(ACTSPACE_SERVICE_DEFINITIONS.pwshTools);

export function registerTools(runtime: ToolRuntimeContract, executor?: ToolExecutor, shell?: PowerShell, sandbox?: SandboxService): readonly Registration[] {
  const enabled = !!shell && !!executor;
  const handle = runtime.register({
    definition: definition(shell),
    visible: () => enabled,
    permission: enabled ? permissionContract(shell, sandbox) : {
      extractResources: () => [], evaluate: () => ({ kind: "deny", code: "CAPABILITY_UNAVAILABLE", reason: unavailable }),
    },
    executor: executor ?? { execute: async () => failed("CAPABILITY_UNAVAILABLE", unavailable) },
  });
  return [{ name: "pwsh", localName: "pwsh", handle }];
}

export async function apply(ctx: CordisContext): Promise<void> {
  const runtime = getService(ctx, TOOL_RUNTIME_SERVICE);
  const dataRoot = getService(ctx, PWSH_SESSION_HOST_VIEW)?.dataRoot;
  if (!runtime || !dataRoot || !ctx.effect) throw new Error("pwsh-tools requires tools.runtime, actspace.host.session and lifecycle effects.");
  const grant = getService(ctx, PROCESS_HOST_PORT);
  const sandbox = getService(ctx, SANDBOX_SERVICE);
  const shell = grant ? await discoverPowerShell() : undefined;
  const executor = shell && grant ? createPowerShellExecutor({
    grant, dataRoot, shell, sandbox, background: getService(ctx, BACKGROUND_TASK_HOST_PORT),
  }) : undefined;
  const registrations = registerTools(runtime, executor, shell, sandbox);
  if (executor) grant?.onProcesses?.(executor);
  const release = executor && grant?.scratch ? getService(ctx, HOST_WRITABLE_ROOTS_SERVICE)?.acquire(grant.scratch.root) : undefined;
  provideService(ctx, PWSH_TOOLS_SERVICE, Object.freeze({
    registrations, definitions: shell ? [{ localName: "pwsh" as const, definition: definition(shell) }] : [],
    ...(shell ? { interpreter: shell } : { unavailableReason: unavailable }),
  }));
  ctx.effect(() => async () => {
    for (const item of registrations) item.handle.beginDrain();
    try { await executor?.dispose(); } finally { release?.(); }
    for (const item of registrations) await item.handle.dispose();
  }, "pwsh-tools");
}
