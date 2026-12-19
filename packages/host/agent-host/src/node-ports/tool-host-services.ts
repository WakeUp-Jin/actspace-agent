import { join } from "node:path";
import { SEARCH_PROVIDER_IDS, type SearchProviderId } from "@actspace/shared";
import { resolveNodeHostRipgrepPath } from "./ripgrep-path.js";
import { FILESYSTEM_HOST_PORT_ID, PROCESS_HOST_PORT_ID, TOOL_POLICY_HOST_PORT_ID, type FilesystemHostGrant, type ProcessHostGrant, type ToolPolicyHostPort } from "@actspace/tool-runtime";
import { createNodeWebToolPorts as createWebtools, WEB_TOOLS_HOST_PORT_ID } from "@actspace/tool-web";
import { createNodeDeepSearchPorts, DEEP_SEARCH_HOST_PORT_ID } from "@actspace/tool-deep-search";
import { createNodeDocumentPorts, DOCUMENT_HOST_PORT_ID } from "@actspace/tool-document";
import { createNodeToolPorts as createImagegeneration, IMAGE_GENERATION_HOST_PORT_ID } from "@actspace/tool-image-generation";
import { createNodeToolPorts as createImageinspection, IMAGE_INSPECTION_HOST_PORT_ID } from "@actspace/tool-image-inspection";
import { createLlmImageInspector, type SessionArtifactReader } from "@actspace/tool-image-inspection";
import type { WebSearchCredentials } from "@actspace/tool-web";
import { createNodeSandboxHostPort, findBundledNono, repoNonoPath, SANDBOX_HOST_PORT_ID } from "@actspace/sandbox";
import { findBundledPythonRuntime, pythonRuntimeForBash, repoPythonRuntimePath, type PythonRuntime, type PythonRuntimeForBash } from "@actspace/python-runtime";

/**
 * `ACTSPACE_NONO_PATH`, then the copy `pnpm sandbox:fetch-nono` fetched when the caller runs from the repo.
 * This package also ships as a CommonJS bundle without `import.meta`, so the repo root comes from the caller.
 */
export function resolveNodeHostNonoPath(env: NodeJS.ProcessEnv = process.env, repoRoot?: string): string | undefined {
  return findBundledNono([env.ACTSPACE_NONO_PATH, repoRoot === undefined ? undefined : repoNonoPath(repoRoot)]);
}
/** `ACTSPACE_PYTHON_RUNTIME`, then the runtime `pnpm python-runtime:prepare` built when the caller runs from the repo. */
export function resolveNodeHostPythonRuntime(env: NodeJS.ProcessEnv = process.env, repoRoot?: string): PythonRuntime | undefined {
  return findBundledPythonRuntime([env.ACTSPACE_PYTHON_RUNTIME, repoRoot === undefined ? undefined : repoPythonRuntimePath(repoRoot)]);
}
/** The bundled Python as the process grant carries it; the extension layer is looked up under `dataRoot` per command. */
export function resolveNodeHostPython(env: NodeJS.ProcessEnv, repoRoot: string | undefined, dataRoot: string): PythonRuntimeForBash | undefined {
  const runtime = resolveNodeHostPythonRuntime(env, repoRoot);
  return runtime === undefined ? undefined : pythonRuntimeForBash(runtime, dataRoot);
}
/** Only the pinned resource is accepted by the Windows backend. Never search the workspace or PATH. */
export function resolveNodeHostWindowsSandboxPath(env: NodeJS.ProcessEnv, repoRoot: string, cliDirectory?: string): string | undefined {
  if (process.platform !== "win32" || process.arch !== "x64") return undefined;
  // The desktop service runs from resources/app/service/dist/runtime-v2. In that layout repoRoot is resources.
  const deployed = cliDirectory === join(repoRoot, "app", "service", "dist", "runtime-v2");
  return env.ACTSPACE_WINDOWS_SANDBOX_PATH ?? join(repoRoot, deployed ? "app" : "dist", "sandbox-components", "win32-x64", "wxc-exec.exe");
}

/**
 * The sandbox Host port on its own (the CLI's `--mock` has no tool ports). `sandboxInherited` comes only from an
 * explicit launch flag; Desktop never sets it. `dataRoot` is the Host's home directory: the secrets file under it is
 * unreadable inside the sandbox, so every Host that runs tools passes it.
 */
export function createNodeSandboxHostServices(options: { readonly python?: PythonRuntimeForBash; readonly windowsSandboxPath?: string; readonly nonoPath?: string; readonly sandboxInherited?: boolean; readonly dataRoot?: string }) {
  return Object.freeze({ [SANDBOX_HOST_PORT_ID]: createNodeSandboxHostPort({ pythonShim: options.python?.shim, windowsSandboxPath: options.windowsSandboxPath, nonoPath: options.nonoPath ?? resolveNodeHostNonoPath(), inherited: options.sandboxInherited === true, ...options.dataRoot === undefined ? {} : { dataRoot: options.dataRoot } }) });
}
/**
 * File and shell tools live in the Harness tree; the Host only grants them the filesystem (roots, artifact resolution)
 * and process execution (roots, forced-shutdown hook, the bundled Python). Web and image tools still receive Host-built ports.
 */
export function createNodeToolHostServices(options: { readonly settings?: Pick<import("@actspace/settings").ServiceSettings, "current" | "read">; readonly onShellProcesses?: (control: { readonly forceTerminate: () => void }) => void; readonly workspaceRoot: string; readonly tmpRoot: string; readonly model?: string; readonly readArtifact: SessionArtifactReader; readonly resolveArtifact?: import("@actspace/tool-runtime").SessionArtifactResolver; readonly windowsSandboxPath?: string; readonly nonoPath?: string; readonly sandboxInherited?: boolean; readonly dataRoot?: string; readonly python?: PythonRuntimeForBash }) {
  const read = (id: string) => options.settings?.read("search", id) || undefined;
  const deepseek = () => options.settings?.read("connection", "deepseek") || read("deepseek");
  const tools = () => options.settings?.current.tools;
  // ServiceSettings replaces its snapshot on commit. Keep only the latest set, O(1) per lookup between commits.
  let previous: readonly string[] | undefined;
  let disabled = new Set<string>();
  const isDisabled = (name: string) => {
    const names = tools()?.disabledTools;
    if (names !== previous) {
      previous = names;
      disabled = new Set(names);
      // Older desktop settings use edit_file_diff for the registered edit_file tool.
      if (disabled.has("edit_file_diff")) disabled.add("edit_file");
    }
    return disabled.has(name);
  };
  const imageKey = () => options.settings?.read("image", "generation");
  // Chat searches through the combined web tool, so hiding web_search alone is insufficient.
  const searchEnabled = (id: SearchProviderId) => tools()?.searchProviders[id]?.enabled ?? (id !== "deepseek");
  const searchKey = (id: SearchProviderId) => {
    if (isDisabled("web_search")) return;
    // DeepSeek shares a model credential and requires an explicit search opt-in.
    if (!searchEnabled(id)) return;
    return id === "deepseek" ? deepseek() : read(id);
  };
  const credentials = (): WebSearchCredentials => {
    const keys: Partial<Record<SearchProviderId, string>> = {};
    for (const id of SEARCH_PROVIDER_IDS) {
      const key = searchKey(id);
      if (key) keys[id] = key;
    }
    return keys;
  };
  // Listing only reads switches. Execution resolves the current credentials.
  const deepSearchEnabled = () => tools()?.deepseekDeepSearchEnabled === true;
  const documentEnabled = () => tools()?.deepseekDocumentEnabled === true;
  return Object.freeze({
    ...createNodeSandboxHostServices(options),
    [TOOL_POLICY_HOST_PORT_ID]: Object.freeze({ isDisabled } satisfies ToolPolicyHostPort),
    [FILESYSTEM_HOST_PORT_ID]: Object.freeze({ workspaceRoot: options.workspaceRoot, ripgrepPath: resolveNodeHostRipgrepPath(), resolveArtifact: options.resolveArtifact } satisfies FilesystemHostGrant),
    [PROCESS_HOST_PORT_ID]: Object.freeze({ workspaceRoot: options.workspaceRoot, tmpRoot: options.tmpRoot, onProcesses: options.onShellProcesses, python: options.python } satisfies ProcessHostGrant),
    [WEB_TOOLS_HOST_PORT_ID]: {
      available: (tool: string) => tool !== "web_search" || SEARCH_PROVIDER_IDS.some(searchEnabled),
      createPorts: () => createWebtools({
        get credentials() { return credentials(); },
        get deepseekFetchApiKey() { return tools()?.deepseekFetchEnabled ? deepseek() : undefined; },
      }),
    } satisfies import("@actspace/tool-web").HostPort,
    [DEEP_SEARCH_HOST_PORT_ID]: { available: deepSearchEnabled, createPorts: (getText) => createNodeDeepSearchPorts({ getText, available: () => deepSearchEnabled() && !isDisabled("web_search"), apiKey: deepseek }) } satisfies import("@actspace/tool-deep-search").HostPort,
    // Attachments here carry no file name, so an artifact_id read is named `attachment`.
    [DOCUMENT_HOST_PORT_ID]: { available: documentEnabled, createPorts: (getText) => createNodeDocumentPorts({ getText, available: documentEnabled, apiKey: deepseek, workspaceRoot: options.workspaceRoot, readArtifact: options.readArtifact }) } satisfies import("@actspace/tool-document").HostPort,
    [IMAGE_GENERATION_HOST_PORT_ID]: {
      available: () => true,
      createPorts: () => createImagegeneration({
        // generateImage reads this once per call, keeping the key and endpoint from the same revision.
        get generation() {
          const apiKey = imageKey();
          const config = options.settings?.current.media.imageGeneration;
          return apiKey && config ? { apiKey, ...config } : undefined;
        },
      }),
    } satisfies import("@actspace/tool-image-generation").HostPort,
    [IMAGE_INSPECTION_HOST_PORT_ID]: { createPorts: (llm: import("@actspace/llm-service").LlmServiceContract, recorder: import("@actspace/llm-service").AuxiliaryRequestRecorder, getText: import("@actspace/shared").ContextTextGetter) => createImageinspection({ readArtifact: options.readArtifact, inspect: createLlmImageInspector({ llm, recorder, getText, routeId: "default", model: options.model ?? "default" }) }) } satisfies import("@actspace/tool-image-inspection").HostPort,
  });
}
/** No filesystem or process grant: the Harness file and shell tools register and report the capability as unavailable. */
export function createUnavailableToolHostServices() {
  return Object.freeze({
    [WEB_TOOLS_HOST_PORT_ID]: { createPorts: () => ({}) },
    [IMAGE_GENERATION_HOST_PORT_ID]: { available: () => false, createPorts: () => ({}) },
    [IMAGE_INSPECTION_HOST_PORT_ID]: { createPorts: () => ({}) },
  });
}
