import { FILESYSTEM_HOST_PORT_ID, PROCESS_HOST_PORT_ID, type FilesystemHostGrant, type ProcessHostGrant } from "@actspace/tool-runtime";
import { createNodeWebToolPorts as createWebtools, WEB_TOOLS_HOST_PORT_ID } from "@actspace/tool-web";
import { createNodeDeepSearchPorts, DEEP_SEARCH_HOST_PORT_ID } from "@actspace/tool-deep-search";
import { REMOTE_HAND_HOST_PORT_ID, type RemoteHandPorts } from "@actspace/tool-remote-hand";
import { createNodeDocumentPorts, DOCUMENT_HOST_PORT_ID, type DocumentArtifactReader } from "@actspace/tool-document";
import { createNodeToolPorts as createImagegeneration, IMAGE_GENERATION_HOST_PORT_ID } from "@actspace/tool-image-generation";
import { createNodeToolPorts as createImageinspection, IMAGE_INSPECTION_HOST_PORT_ID } from "@actspace/tool-image-inspection";
import { createLlmImageInspector } from "@actspace/tool-image-inspection";
import { createNodeSandboxHostPort, SANDBOX_HOST_PORT_ID } from "@actspace/sandbox";
import { IMAGE_INSPECTION_CREDENTIAL_REF } from "./credential-resolver";
import type { DesktopRuntimeModelPort } from "./model-port";
export function createDesktopToolHostServices(options: { readonly workspaceRoot: string; readonly tmpRoot: string; readonly modelRuntime: DesktopRuntimeModelPort; readonly readArtifact: DocumentArtifactReader; readonly resolveArtifact?: import("@actspace/tool-runtime").SessionArtifactResolver; readonly nonoPath?: string; /** 主目录：里面的密钥文件在沙箱里不可读。 */ readonly dataRoot?: string; readonly python?: import("@actspace/python-runtime").PythonRuntimeForBash; /** 连接的服务器和它们的工具（`tool-remote-hand` 的端口数据）；没有时不提供端口。 */ readonly remoteHand?: RemoteHandPorts }) {
  return Object.freeze({
    [SANDBOX_HOST_PORT_ID]: createNodeSandboxHostPort({ nonoPath: options.nonoPath, ...options.dataRoot === undefined ? {} : { dataRoot: options.dataRoot } }),
    // File and shell tools live in the Harness; Desktop only grants roots, artifact resolution and the bundled Python.
    [FILESYSTEM_HOST_PORT_ID]: Object.freeze({ workspaceRoot: options.workspaceRoot, resolveArtifact: options.resolveArtifact } satisfies FilesystemHostGrant),
    [PROCESS_HOST_PORT_ID]: Object.freeze({ workspaceRoot: options.workspaceRoot, tmpRoot: options.tmpRoot, python: options.python } satisfies ProcessHostGrant),
    [WEB_TOOLS_HOST_PORT_ID]: { createPorts: () => createWebtools({
      // Ports live as long as the Harness; each search must observe settings changes.
      get deepseekFetchApiKey() { return options.modelRuntime.getToolEnvironment().deepseekFetchApiKey; },
      get credentials() { return options.modelRuntime.getToolEnvironment().searchCredentials; },
    }) } satisfies import("@actspace/tool-web").HostPort,
    // O(1) reads: `available` runs on every model request to decide whether the model sees deep_search.
    [DEEP_SEARCH_HOST_PORT_ID]: {
      available: () => options.modelRuntime.isDeepseekDeepSearchAvailable?.() === true,
      createPorts: () => createNodeDeepSearchPorts({
        available: () => options.modelRuntime.isDeepseekDeepSearchAvailable?.() === true,
        apiKey: () => options.modelRuntime.getDeepseekApiKey?.(),
      }),
    } satisfies import("@actspace/tool-deep-search").HostPort,
    // One port per Harness: its parsed-document cache is shared by every Session and cleared on dispose.
    [DOCUMENT_HOST_PORT_ID]: {
      available: () => options.modelRuntime.isDeepseekDocumentAvailable?.() === true,
      createPorts: () => createNodeDocumentPorts({
        available: () => options.modelRuntime.isDeepseekDocumentAvailable?.() === true,
        apiKey: () => options.modelRuntime.getDeepseekApiKey?.(),
        workspaceRoot: options.workspaceRoot,
        readArtifact: options.readArtifact,
      }),
    } satisfies import("@actspace/tool-document").HostPort,
    ...(options.remoteHand === undefined ? {} : { [REMOTE_HAND_HOST_PORT_ID]: { available: () => true, createPorts: () => options.remoteHand! } satisfies import("@actspace/tool-remote-hand").HostPort }),
    [IMAGE_GENERATION_HOST_PORT_ID]: { createPorts: () => ({ generate_image: (...args: Parameters<NonNullable<import("@actspace/tool-image-generation").ToolPorts["generate_image"]>>) => createImagegeneration({ generation: options.modelRuntime.getToolEnvironment().imageGeneration }).generate_image!(...args) }) } satisfies import("@actspace/tool-image-generation").HostPort,
    [IMAGE_INSPECTION_HOST_PORT_ID]: { createPorts: (llm: import("@actspace/llm-service").LlmServiceContract, recorder: import("@actspace/llm-service").AuxiliaryRequestRecorder) => ({
      inspect_image: (...args: Parameters<NonNullable<import("@actspace/tool-image-inspection").ToolPorts["inspect_image"]>>) => {
        // The Harness outlives Settings edits; resolve the binding for each call.
        const inspection = options.modelRuntime.resolveImageInspectionModel();
        return createImageinspection({ readArtifact: options.readArtifact, ...(inspection.ok ? { inspect: createLlmImageInspector({ llm, recorder, routeId: "default", model: inspection.model.key, credentialRef: IMAGE_INSPECTION_CREDENTIAL_REF }) } : {}) }).inspect_image!(...args);
      },
    }) } satisfies import("@actspace/tool-image-inspection").HostPort,
  });
}
