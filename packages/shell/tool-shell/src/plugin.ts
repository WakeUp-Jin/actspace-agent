import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { requireService as requireTextsService, serviceKey as textsServiceKey } from "@actspace/cordis-adapter";
import { TEXTS } from "./texts.js";
import { realpath } from "node:fs/promises";
import { analyzeCommandPrefixGrant } from "./command-prefix.js";
import { queryPathsWithinWorkspace } from "./query-paths.js";
import { HOST_WRITABLE_ROOTS_SERVICE, type HostWritableRoots, isPathWithin, PROCESS_HOST_PORT, TOOL_RUNTIME_SERVICE, type BundledPythonGrant, type ProcessHostGrant } from "@actspace/tool-runtime";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { getBashHardRejectReason } from "./command-rules.js";
import { detectScriptCommand, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolExecutionContext, ToolDefinition, ToolRuntimeContract, ToolPermissionContract } from "@actspace/tool-runtime";
import { ACTSPACE_SERVICE_DEFINITIONS, ACTSPACE_SERVICE_IDS, bindServiceType, getService, provideService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { BACKGROUND_TASK_HOST_PORT, type BackgroundTaskHost } from "@actspace/background-tasks";
import { SANDBOX_SERVICE, type SandboxService, type SandboxStatus } from "@actspace/sandbox/types";
import { SHELL_TOOLS_PLUGIN_ID, type SHELL_TOOLS_TOOLS } from "./manifest.js";
import { createNodeBashToolPorts, within } from "./node-ports.js";
import { ScratchOwners } from "./scratch.js";

function createGrantedPorts(grant: ProcessHostGrant, writableRoots: HostWritableRoots | undefined, background: BackgroundTaskHost | undefined, sandbox: SandboxService | undefined, dataRoot: string, scratchOwner: (sessionId: string) => string, getText?: import("@actspace/shared").ContextTextGetter): ToolPorts {
  const ports = createNodeBashToolPorts({ writableRoots, getText, scratch: grant.scratch, lifetime: grant.lifetime, workspaceRoot: grant.workspaceRoot, tmpRoot: grant.tmpRoot, dataRoot, sandbox, background, scratchOwner, ...(grant.python === undefined ? {} : { python: grant.python }) });
  grant.onProcesses?.(ports);
  return ports;
}

export type ToolName = (typeof SHELL_TOOLS_TOOLS)[number];
export type ToolHandler = (args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext) => Promise<ToolBodyResult>;
export type ToolPorts = Partial<Readonly<Record<ToolName, ToolHandler>>> & {
  readonly available?: boolean;
  readonly hasRunningBackgroundTask?: (sessionId: string) => boolean;
  /** Host temp root, never itself a permission grant. */
  readonly scratchRoot?: string;
  readonly scratchDirectory?: (sessionId: string) => string;
  /** The Python the app ships (from the process grant); absent when it does not. */
  readonly python?: BashPythonRuntime;
  readonly dispose?: () => Promise<void>;
};
/** The bundled Python as the process grant describes it; see `BundledPythonGrant` for what each field feeds. */
export type BashPythonRuntime = BundledPythonGrant;
export type ToolRegistration = { readonly name: string; readonly localName: ToolName; readonly handle: ReturnType<ToolRuntimeContract["register"]> };
/** The `tools.shell-tools` service: what other plugins (the prompt, forks) read about Bash in this Harness. */
export type ShellToolsService = {
  readonly registrations: readonly ToolRegistration[];
  readonly definitions: readonly (typeof TOOL_DEFINITIONS)[number][];
  readonly hasRunningBackgroundTask: (sessionId: string) => boolean;
  readonly scratchRoot?: string;
  /** A Session's scratch directory (`ACTSPACE_SCRATCH` of its commands); absent without a scratch root. */
  readonly scratchDirectory?: (sessionId: string) => string;
  /** Makes `sessionId` work in `ownerSessionId`'s scratch directory until the returned function is called. */
  readonly shareScratchDirectory?: (sessionId: string, ownerSessionId: string) => () => void;
  readonly python?: BashPythonRuntime;
};
export const SHELL_TOOLS_SERVICE = bindServiceType<ShellToolsService>(ACTSPACE_SERVICE_DEFINITIONS.shellTools);
/** 这个包用到的 Session Host 端口：只要数据目录。 */
export const SHELL_SESSION_HOST_VIEW = serviceView<{ readonly dataRoot?: string }>(ACTSPACE_SERVICE_IDS.hostSession);

/**
 * The Host grants process execution (roots, shutdown hook); this plugin owns Bash itself. `sandbox` is absent when
 * the sandbox plugin is not loaded; commands then only run after approval for outside the sandbox. Without the
 * process grant, `bash` registers but reports CAPABILITY_UNAVAILABLE. `session.dataRoot` holds
 * `sessions/<id>/bash-log/`, where command logs go.
 */
export async function apply(ctx: CordisContext): Promise<void> {
  const runtime = getService(ctx, TOOL_RUNTIME_SERVICE);
  const dataRoot = getService(ctx, SHELL_SESSION_HOST_VIEW)?.dataRoot;
  if (!runtime || !dataRoot) throw new Error("shell-tools requires tools.runtime and actspace.host.session.");
  // Win32 sessions get their command tool from the independent PowerShell plugin.
  // Keep the service contract for existing consumers without probing Git or owning processes.
  if (process.platform === "win32") {
    provideService(ctx, SHELL_TOOLS_SERVICE, Object.freeze({
      registrations: [], definitions: [], hasRunningBackgroundTask: () => false,
    }));
    return;
  }
  const texts = requireTextsService(ctx, textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "tool-shell");
  if (!ctx.effect) throw new Error("Context text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry));
  const getText: import("@actspace/shared").ContextTextGetter = (id, variables) => texts.get(id, variables);
  const sandbox = getService(ctx, SANDBOX_SERVICE);
  const definitions = bashDefinitions(process.platform, await sandbox?.status("tool", "bash") ?? { available: false, isolation: "sandboxed", reasons: [] });
  const grant = getService(ctx, PROCESS_HOST_PORT);
  const scratchOwners = grant?.lifetime?.use(Symbol.for("actspace.shell-tools.scratch-owners"), () => ({ value: new ScratchOwners() })) ?? new ScratchOwners();
  const writableRoots = getService(ctx, HOST_WRITABLE_ROOTS_SERVICE);
  const ports: ToolPorts = grant ? createGrantedPorts(grant, writableRoots, getService(ctx, BACKGROUND_TASK_HOST_PORT), sandbox, dataRoot, scratchOwners.ownerOf, getText) : {};
  let registrations: readonly ToolRegistration[];
  try { registrations = registerTools(runtime, ports, sandbox, writableRoots, definitions); }
  catch (error) { await ports.dispose?.(); throw error; }
  const scratchRoot = ports.scratchRoot;
  const service: ShellToolsService = Object.freeze({
    registrations, definitions: ports.available === false ? [] : definitions, hasRunningBackgroundTask: ports.hasRunningBackgroundTask ?? (() => false), scratchRoot, python: ports.python,
    ...(scratchRoot === undefined ? {} : {
      scratchDirectory: ports.scratchDirectory,
      shareScratchDirectory: (sessionId: string, ownerSessionId: string) => grant?.scratch?.share(sessionId, ownerSessionId) ?? scratchOwners.share(sessionId, ownerSessionId),
    }),
  });
  provideService(ctx, SHELL_TOOLS_SERVICE, service);
  ctx.effect?.(() => async () => {
    const results = await Promise.allSettled([...registrations].reverse().map((item) => item.handle.dispose()));
    if (ports.dispose) results.push(...await Promise.allSettled([ports.dispose()]));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map((item) => item.reason), "shell-tools cleanup failed.");
  }, "shell-tools");
}
export function registerTools(runtime: ToolRuntimeContract, ports: ToolPorts, sandbox?: SandboxService, writableRoots?: HostWritableRoots, definitions = TOOL_DEFINITIONS): readonly ToolRegistration[] {
  const registrations: ToolRegistration[] = [];
  try {
    for (const item of definitions) {
      const handler = ports[item.localName] ?? (async () => ({ status: "failed" as const, modelOutput: [{ type: "text" as const, text: `${item.localName} Host capability is unavailable.` }], summary: `${item.localName} unavailable`, failure: { code: "CAPABILITY_UNAVAILABLE", message: `${item.localName} Host capability is unavailable.`, retryable: false } }));
      registrations.push(Object.freeze({ name: item.definition.name, localName: item.localName, handle: runtime.register({ definition: item.definition, ...(ports.available === false ? { visible: () => false } : {}), executor: { concurrencySafe: item.definition.concurrency !== "exclusive", execute: handler }, permission: permissionContract(item.localName, sandbox, ports.scratchDirectory, writableRoots) }) }));
    }
    return Object.freeze(registrations);
  } catch (error) {
    for (const item of registrations.reverse()) item.handle.beginDrain();
    throw error;
  }
}

/**
 * `noSandbox` on the process resource is what the user approves: `full-access`, an escalation request, or a sandbox that
 * is missing or cannot serve the tool template. Execution follows the admitted value, never a later mode or status.
 */
function permissionContract(name: ToolName, sandbox: SandboxService | undefined, scratchDirectory?: (sessionId: string) => string, writableRoots?: HostWritableRoots): ToolPermissionContract {
  if (name !== "bash") return { extractResources: () => [], evaluate: () => ({ kind: "allow" as const }) };
  const contract: ToolPermissionContract = {
    grantAudience: { pluginId: SHELL_TOOLS_PLUGIN_ID, permissionDomain: "bash", policyVersion: 1 },
    extractResources: async (args, context) => {
      const command = typeof args.command === "string" ? args.command : "";
      const workspace = await realpath(context.workspaceRoot);
      const cwd = await realpath(resolve(context.workspaceRoot, typeof args.cwd === "string" ? args.cwd : "."));
      const edits = context.sessionId ? writableRoots?.pluginEdits(context.sessionId) : undefined;
      const workspaceRoot = edits?.flatMap(edit => [edit.worktree, edit.repo])
        .find(root => within(root, cwd)) ?? workspace;
      const noSandbox = context.mode === "full-access" || escalation(args) === "requested" || !(await sandbox?.status("tool", "bash"))?.available;
      let analysis = !noSandbox && isPathWithin(workspaceRoot, cwd) ? analyzeCommandPrefixGrant(command) : undefined;
      const scriptRoots = analysis && context.sessionId && scratchDirectory ? [scratchDirectory(context.sessionId)] : [];
      if (analysis && !await queryPathsWithinWorkspace(analysis, cwd, workspaceRoot, scriptRoots)) analysis = undefined;
      const script = detectScriptCommand(command);
      return [{ kind: "process" as const, access: "execute" as const, commandDigest: createHash("sha256").update(command).digest("hex"), cwd, workspaceRoot, noSandbox, dynamic: false, ...(analysis ? { argv: analysis.argv, grantPrefix: analysis.prefix } : {}), ...(script ? { script } : {}) }];
    },
    evaluate: (args, resources, context) => {
      const command = typeof args.command === "string" ? args.command : "";
      const cwd = typeof args.cwd === "string" ? resolve(context.workspaceRoot, args.cwd) : context.workspaceRoot;
      const resource = resources.find(item => item.kind === "process");
      const root = resource?.workspaceRoot ?? context.workspaceRoot;
      if (resource && !isPathWithin(root, resource.cwd)) return { kind: "deny", code: "WORKSPACE_BOUNDARY_DENIED", reason: "Bash cwd is outside the allowed directories." };
      const reason = getBashHardRejectReason(command, resource?.cwd ?? cwd, root);
      if (reason) return { kind: "deny" as const, code: "BASH_COMMAND_DENIED", reason };
      const escalated = escalation(args);
      if (escalated === "invalid") return { kind: "deny" as const, code: "BASH_ESCALATION_INVALID", reason: "sandbox_permissions and justification must be given together." };
      if (context.mode === "full-access") return { kind: "allow" as const };
      if (escalated === "requested") return { kind: "ask" as const, reason: args.justification as string, risk: "high" as const, reusable: false };
      if (resources.some(resource => resource.kind === "process" && resource.noSandbox)) {
        return { kind: "ask" as const, reason: "Bash 没有可用的隔离环境。批准后，这条命令将在沙箱外运行一次。", risk: "high" as const, reusable: false };
      }
      return { kind: "ask" as const, reason: "Allow Bash to run this command once?", risk: "high" as const, reusable: resources.some(resource => resource.kind === "process" && resource.grantPrefix !== undefined) };
    },
    suggestGrants: (_args, resources) => resources.flatMap(resource => resource.kind === "process" && resource.grantPrefix && resource.workspaceRoot && resource.noSandbox === false ? [{
      action: "process.execute" as const, access: "execute" as const,
      selector: { kind: "command_prefix" as const, prefix: resource.grantPrefix, cwdRoot: resource.workspaceRoot },
      label: `允许当前会话在 ${resource.workspaceRoot} 内运行符合规则的 ${resource.grantPrefix.join(" ")} 命令；执行环境沿用现有设置`,
    }] : []),
  };
  return Object.freeze(contract);
}
/** The schema checks each field; asking without saying why, or saying why without asking, is a malformed call in every mode. */
function escalation(args: Readonly<Record<string, RuntimeJsonValue>>): "none" | "requested" | "invalid" {
  const requested = args.sandbox_permissions === "require_escalated";
  const justified = typeof args.justification === "string" && args.justification.trim() !== "";
  return requested && justified ? "requested" : requested || "justification" in args ? "invalid" : "none";
}
/** `blockMs` had no description; models sent tests to the background with 0 or 1 and started the next run on top. */
const BLOCK_MS_DESCRIPTION = "Milliseconds to wait for the command. If it finishes in time, its output is returned by this call; otherwise it keeps running as a background task and you are notified when it ends. Set it long enough for tests, builds and type checks to finish (up to 600000). Use 0 only for a command that is meant to keep running, such as a dev server.";
type DefinitionEntry = { readonly localName: ToolName; readonly definition: ToolDefinition };
const SHELL = ["process"] as const;
export function bashDefinitions(platform: NodeJS.Platform, status?: SandboxStatus): readonly DefinitionEntry[] {
  const inherited = status?.isolation === "inherited";
  const sandboxed = !inherited && (status?.available ?? true);
  const mac = platform === "darwin";
  const hostAccess = "Outside the sandbox, including in full-access, the network is open under host permissions and host credential access applies.";
  const approval = "In default mode, running outside the sandbox requires one-time approval.";
  const credentials = platform === "linux" ? "Linux keyring files are also protected."
    : !mac ? ""
    : status?.backend?.id === "nono" ? "The macOS keychain is blocked (git push over HTTPS, gh)."
    : "The sandbox blocks reads of macOS keychain files. Authentication can fail for git push over HTTPS and gh.";
  const isolation = inherited ? "The outer sandbox controls network and credential access even in full-access. This tool cannot lift its restrictions."
    : !sandboxed ? `No compatible Bash sandbox is available. ${approval} ${hostAccess}`
    : `In the sandbox the network is open. Use the workspace, temporary files or registered worktrees. The plugin main checkout, Git hooks and Git configuration are protected. Credential directories are unreadable. ${credentials} ${approval} ${hostAccess}`;
  const escalationHint = inherited ? "Cannot bypass the outer sandbox."
    : "Run this command outside the sandbox. Requires justification and asks the user to approve this one run. Request it only after the sandbox blocked the command, or when the command clearly must write outside the workspace"
      + (sandboxed && mac ? " or use the keychain (git push over HTTPS, gh). In the sandbox gh may report an invalid token" : "")
      + ". Do not request it up front.";
  return Object.freeze([
    definition("bash", ["agent"], "Run one non-interactive command in the workspace or a plugin repository or worktree registered to this session. Large output returns a bounded head plus a full output file reference. Read the resolved output path with read_file offset/limit or grep; do not rerun the command with head to recover output. Use dedicated file and search tools instead of shell equivalents. " + isolation, SHELL, "exclusive", objectSchema({
      command: stringSchema("Shell command."), cwd: stringSchema("Working directory."), blockMs: { type: "integer", minimum: 0, maximum: 600_000, default: 30_000, description: BLOCK_MS_DESCRIPTION }, intent: { type: "string", minLength: 1, maxLength: 120 },
      notifyOnOutput: { type: "object", properties: { pattern: stringSchema("Regular expression matched against output lines."), reason: { type: "string", minLength: 1, maxLength: 80 }, debounceMs: { type: "integer", minimum: 5_000, default: 5_000 } }, required: ["pattern", "reason"], additionalProperties: false },
      sandbox_permissions: { type: "string", enum: ["require_escalated"], description: escalationHint },
      justification: { type: "string", minLength: 1, maxLength: 200, description: "One sentence shown to the user on the approval card: why this command must run outside the sandbox. Only with sandbox_permissions." },
    }, ["command", "intent"]), ["/command"]),
  ]);
}
export const TOOL_DEFINITIONS = bashDefinitions(process.platform);
function definition(localName: ToolName, modes: ToolDefinition["modes"], description: string, capabilities: readonly string[], concurrency: ToolDefinition["concurrency"], inputSchema: ToolDefinition["inputSchema"], sensitiveArgumentPaths: readonly string[] = []): DefinitionEntry {
  return Object.freeze({ localName, definition: Object.freeze({ abiVersion: 2, pluginId: SHELL_TOOLS_PLUGIN_ID, name: localName, definitionVersion: 1, description, inputSchema, effects: capabilities.map((capabilityId) => ({ capabilityId, mode: capabilityId === "filesystem.write" ? "write" as const : capabilityId === "process" ? "execute" as const : "use" as const, resourceScope: "workspace" })), modes, concurrency, sensitiveArgumentPaths, resultSchemaVersion: 1 }) });
}
function objectSchema(properties: Readonly<Record<string, unknown>>, required: readonly string[]) { return Object.freeze({ type: "object", properties, required, additionalProperties: false }); }
function stringSchema(description: string) { return Object.freeze({ type: "string", description, minLength: 1 }); }
