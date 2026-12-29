import { createHash } from "node:crypto";
import { createFakeComputerUse } from "@actspace/computer-use/testing";
import type { ComputerUseErrorCode, ComputerUseFrameRecord, ComputerUseToolPreview } from "@actspace/computer-use";
import { ContextTextRegistry } from "@actspace/context-texts";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { createCoreCodecRegistry, SessionJournal } from "@actspace/session-journal";
import { coreEvent, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { ToolRegistry, ToolRuntime, type ToolArtifactOwner, type ToolExecutionResult, type ToolPreparedEnvironment } from "@actspace/tool-runtime";
import { apply } from "../plugin.js";

export const preview = (result: ToolExecutionResult) => result.renderer?.props as ComputerUseToolPreview;
export const text = (result: ToolExecutionResult) => result.modelOutput.map(block => block.type === "text" ? block.text : "").join("");
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function fixture(withHost = true) {
  const texts = new ContextTextRegistry();
  const state = { disabled: false, denied: undefined as ComputerUseErrorCode | undefined, sessionId: "s" };
  const runtime = new ToolRuntime({ texts, registry: new ToolRegistry(texts, { isDisabled: () => state.disabled }) });
  const files = new Map<string, { bytes: Uint8Array; owner: ToolArtifactOwner }>();
  const verified: ComputerUseFrameRecord[] = [];
  const { provider, controller, port } = createFakeComputerUse({
    sessionFeedback: true,
    reviewDirect: async () => "guide",
    authorize: () => state.denied,
    verifyArtifact: async (caller, record) => {
      verified.push(record);
      const file = files.get(record.artifact.artifactId);
      return !!file && file.owner.name === "computer_use" && file.owner.pluginId === "actspace.computer-use"
        && file.owner.callId === record.callId && file.owner.sessionId === caller.sessionId && digest(file.bytes) === record.artifact.sha256;
    },
  });
  const session = { journal: new SessionJournal({ registry: createCoreCodecRegistry() }) };
  session.journal.append(coreEvent("turn/start", { turnId: "t", agentRunId: "run", mode: "agent", modeRevision: 0 }));
  session.journal.append(coreEvent("step/start", { turnId: "t", stepId: "step", agentRunId: "run", stepIndex: 1 }));
  const load = async () => {
    const ctx = new CordisContextClass();
    ctx.provide("tools.runtime", runtime);
    ctx.provide("context.texts", texts);
    ctx.provide("session.runtime", { getOpen: (id: string) => id === state.sessionId ? session : undefined });
    if (withHost) ctx.provide("actspace.host.tools.computer-use", port);
    await ctx.plugin({ apply: inner => apply(inner as never) });
    return ctx;
  };
  const ctx = await load();
  const env: ToolPreparedEnvironment = {
    workspaceRoot: process.cwd(), hostCapabilities: new Set(["computer-use"]),
    capabilitySet: { ids: [], has: () => false, get: () => { throw new Error("No extra capabilities"); } },
    createArtifact: async ({ bytes, mediaType, owner }) => {
      const artifactId = "file-" + (files.size + 1);
      files.set(artifactId, { bytes, owner });
      return { artifactId, mediaType, size: bytes.byteLength, sha256: digest(bytes) };
    },
    journal: {
      async recordDispatch() {}, async checkpointBeforeBody() {},
      async commitResult(result) {
        const { callId, pluginId, name, status, modelOutput, summary, detail, artifacts, failure, renderer } = result;
        session.journal.append(coreEvent("tool/result", { callId, pluginId, name, status, modelOutput, summary, detail, artifacts, failure: failure ?? null, renderer: renderer ?? null }, { surface: { kind: "append" } }));
      },
    },
  };
  let count = 0;
  const batch = async (inputs: RuntimeJsonValue[], extra?: Partial<ToolPreparedEnvironment>) => {
    const calls = inputs.map(args => {
      const call = { callId: "call-" + ++count, name: "computer_use", sessionId: state.sessionId, agentRunId: "run", turnId: "t", stepId: "step" };
      session.journal.append(coreEvent("tool/call", { ...call, pluginId: "actspace.computer-use", requestId: "request", args: {} }));
      return { ...call, arguments: args };
    });
    return runtime.executeBatch(calls, { ...env, ...extra });
  };
  const run = async (args: RuntimeJsonValue, extra?: Partial<ToolPreparedEnvironment>) => (await batch([args], extra))[0];
  return { runtime, load, ctx, texts, provider, controller, verified, files, state, session, run, batch };
}
