import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { requireService as requireTextsService, serviceKey as textsServiceKey } from "@actspace/cordis-adapter";
import { TEXTS } from "./texts.js";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { TOOL_RUNTIME_SERVICE, type ToolBodyResult, type ToolExecutionContext, type ToolDefinition, type ToolRuntimeContract, type ToolPermissionContract } from "@actspace/tool-runtime";
import { getService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { LLM_AUXILIARY_REQUESTS_SERVICE, LLM_SERVICE, type AuxiliaryRequestRecorder, type LlmServiceContract } from "@actspace/llm-service";
import { IMAGE_INSPECTION_PLUGIN_ID, type IMAGE_INSPECTION_TOOLS } from "./manifest.js";

export type ToolName = (typeof IMAGE_INSPECTION_TOOLS)[number];
export type ToolHandler = (args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext) => Promise<ToolBodyResult>;
export type ToolPorts = Partial<Readonly<Record<ToolName, ToolHandler>>> & { readonly dispose?: () => Promise<void> };
export const IMAGE_INSPECTION_HOST_PORT_ID = "actspace.host.tools.image-inspection" as const;
export type HostPort = { readonly createPorts: (llm: LlmServiceContract, recorder: AuxiliaryRequestRecorder, getText: import("@actspace/shared").ContextTextGetter) => ToolPorts | Promise<ToolPorts> };
export const IMAGE_INSPECTION_HOST_PORT = serviceKey<HostPort>(IMAGE_INSPECTION_HOST_PORT_ID);
export type ToolRegistration = { readonly name: string; readonly localName: ToolName; readonly handle: ReturnType<ToolRuntimeContract["register"]> };

export async function apply(ctx: CordisContext): Promise<void> {
  const runtime = getService(ctx, TOOL_RUNTIME_SERVICE);
  const host = getService(ctx, IMAGE_INSPECTION_HOST_PORT);
  if (!runtime || !host) throw new Error("image-inspection requires tools.runtime and actspace.host.tools.image-inspection.");
  const llm = getService(ctx, LLM_SERVICE);
  if (!llm) throw new Error("image-inspection requires llm.service.");
  const recorder = getService(ctx, LLM_AUXILIARY_REQUESTS_SERVICE);
  if (!recorder) throw new Error("image-inspection requires llm.auxiliary-requests.");
  const texts = requireTextsService(ctx, textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "tool-image-inspection");
  if (!ctx.effect) throw new Error("Context text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry));
  const getText: import("@actspace/shared").ContextTextGetter = (id, variables) => texts.get(id, variables);
  const ports = await host.createPorts(llm, recorder, getText);
  let registrations: readonly ToolRegistration[];
  try { registrations = registerTools(runtime, ports); }
  catch (error) { await ports.dispose?.(); throw error; }
  ctx.provide?.("tools.image-inspection", Object.freeze({ registrations, definitions: TOOL_DEFINITIONS }));
  ctx.effect?.(() => async () => {
    const results = await Promise.allSettled([...registrations].reverse().map((item) => item.handle.dispose()));
    if (ports.dispose) results.push(...await Promise.allSettled([ports.dispose()]));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map((item) => item.reason), "image-inspection cleanup failed.");
  }, "image-inspection");
}
export function registerTools(runtime: ToolRuntimeContract, ports: ToolPorts): readonly ToolRegistration[] {
  const registrations: ToolRegistration[] = [];
  try {
    for (const item of TOOL_DEFINITIONS) {
      const handler = ports[item.localName] ?? (async () => ({ status: "failed" as const, modelOutput: [{ type: "text" as const, text: `${item.localName} Host capability is unavailable.` }], summary: `${item.localName} unavailable`, failure: { code: "CAPABILITY_UNAVAILABLE", message: `${item.localName} Host capability is unavailable.`, retryable: false } }));
      registrations.push(Object.freeze({ name: item.definition.name, localName: item.localName, handle: runtime.register({ definition: item.definition, executor: { concurrencySafe: item.definition.concurrency !== "exclusive", execute: handler }, permission: permissionContract() }) }));
    }
    return Object.freeze(registrations);
  } catch (error) {
    for (const item of registrations.reverse()) item.handle.beginDrain();
    throw error;
  }
}

function permissionContract(): ToolPermissionContract {
  return { extractResources: () => [], evaluate: () => ({ kind: "allow" as const }) };
}
type DefinitionEntry = { readonly localName: ToolName; readonly definition: ToolDefinition };
export const TOOL_DEFINITIONS: readonly DefinitionEntry[] = Object.freeze([
  definition("inspect_image", ["plan", "agent"], "Inspect an image artifact already owned by this Session and answer a specific visual question.", ["network"] as const, "read-only", objectSchema({ artifact_id: stringSchema("Session-owned image artifact id."), question: stringSchema("Specific visual question.") }, ["artifact_id", "question"])),
]);
function definition(localName: ToolName, modes: ToolDefinition["modes"], description: string, capabilities: readonly string[], concurrency: ToolDefinition["concurrency"], inputSchema: ToolDefinition["inputSchema"], sensitiveArgumentPaths: readonly string[] = []): DefinitionEntry {
  return Object.freeze({ localName, definition: Object.freeze({ abiVersion: 2, pluginId: IMAGE_INSPECTION_PLUGIN_ID, name: localName, definitionVersion: 1, description, inputSchema, effects: capabilities.map((capabilityId) => ({ capabilityId, mode: capabilityId === "filesystem.write" ? "write" as const : capabilityId === "process" ? "execute" as const : "use" as const, resourceScope: "workspace" })), modes, concurrency, sensitiveArgumentPaths, resultSchemaVersion: 1 }) });
}
function objectSchema(properties: Readonly<Record<string, unknown>>, required: readonly string[]) { return Object.freeze({ type: "object", properties, required, additionalProperties: false }); }
function stringSchema(description: string) { return Object.freeze({ type: "string", description, minLength: 1 }); }
