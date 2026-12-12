import { resolvePublishedModel } from "@actspace/settings";
import { fileReferenceBlocks, responseExcerptBlocks } from "@actspace/shared";
import { validateRunReferences } from "@actspace/shared/composer-reference-validation";
import { resolveWorkspaceFileReference } from "../node-ports/workspace-file-reference.js";
import { isDeepStrictEqual } from "node:util";
import { isRuntimeJsonValue, type RuntimeJsonValue, type TaskCommand, type TaskConfiguration } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, parseSpaceTurnContext, integerParam, isRecord, stringParam } from "@actspace/shared/host-protocol";
import type { HostConfig } from "../config.js";

import { defineHostPlugin, fields, workspace, type Params } from "./plugin.js";
import { TaskPositions } from "../task-positions.js";

export const tasksPlugin = defineHostPlugin("tasks", ({ add, options, registry }) => {
  const { application: app, uploads, config } = options;
  const positions = new TaskPositions();
/** Rewind refusals keep their code in the message so the desktop adapter can show the same wording as a local Session. */
function rewindHostError(error: unknown): HostError | undefined {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : undefined;
  if (code === "SESSION_BUSY") return new HostError("CONFLICT", "SESSION_BUSY", true);
  if (code === "REWIND_CONFLICT") return new HostError("CONFLICT", "REWIND_CONFLICT");
  if (code === "REWIND_TURN_NOT_FOUND" || code === "REWIND_INHERITED" || code === "REWIND_UNAVAILABLE") return new HostError("FORBIDDEN", code);
  return undefined;
}

function revision(input: Params) { return integerParam(input, "revision", Number.MAX_SAFE_INTEGER); }
function configuration(input: unknown, config: HostConfig): TaskConfiguration {
  if (!isRecord(input)) throw new HostRequestError("Invalid task configuration");
  fields(input, ["connectionId", "model", "durationMs", "deadline", "thinkingEnabled", "reasoningEffort", "selectedSkillIds"]);
  if (input.connectionId !== undefined) stringParam(input, "connectionId", 128);
  const model = typeof input.model === "string" ? resolvePublishedModel(config.providers, input.model,
    typeof input.connectionId === "string" ? input.connectionId : undefined) : undefined;
  if (input.model !== undefined && input.model !== null && !model) throw new HostRequestError("Model is not published by this Host");
  for (const key of ["durationMs", "deadline"]) if (input[key] !== undefined) integerParam(input, key, Number.MAX_SAFE_INTEGER);
  if (input.thinkingEnabled !== undefined && typeof input.thinkingEnabled !== "boolean") throw new HostRequestError("Invalid thinkingEnabled");
  if (input.reasoningEffort !== undefined && !["minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(String(input.reasoningEffort))) throw new HostRequestError("Invalid reasoningEffort");
  if (input.selectedSkillIds !== undefined && (!Array.isArray(input.selectedSkillIds) || input.selectedSkillIds.length > 100 || input.selectedSkillIds.some(id => typeof id !== "string" || !id.length || id.length > 256))) throw new HostRequestError("Invalid selectedSkillIds");
  return model ? { ...input, model } : input as TaskConfiguration;
}
function taskCommand(params: Params, config: HostConfig): TaskCommand {
  const sessionId = stringParam(params, "sessionId", 128), op = stringParam(params, "op", 32);
  switch (op) {
    case "snapshot": fields(params, ["sessionId", "op"]); return { sessionId, op };
    case "configure": fields(params, ["sessionId", "op", "configuration"]); return { sessionId, op, configuration: configuration(params.configuration, config) };
    case "stop": fields(params, ["sessionId", "op", "runId"]); return { sessionId, op, runId: stringParam(params, "runId", 128) };
    case "resume": fields(params, ["sessionId", "op", "revision"]); return { sessionId, op, revision: revision(params) };
    case "cancel": fields(params, ["sessionId", "op", "taskId", "revision"]); return { sessionId, op, taskId: stringParam(params, "taskId", 128), revision: revision(params) };
    case "move": fields(params, ["sessionId", "op", "taskId", "beforeTaskId", "revision"]); return { sessionId, op, taskId: stringParam(params, "taskId", 128), beforeTaskId: stringParam(params, "beforeTaskId", 128), revision: revision(params) };
    case "designate": fields(params, ["sessionId", "op", "taskId", "runId", "revision"]); return { sessionId, op, taskId: stringParam(params, "taskId", 128), runId: params.runId === null ? null : stringParam(params, "runId", 128), revision: revision(params) };
    default: throw new HostRequestError("Invalid task command");
  }
}
function noModel(): HostError {
  return new HostError("FORBIDDEN", "NO_MODEL_CONFIGURED: this server has no model configured, so it only offers its tools. Run `actspace-agent model add` on the server to make it a full Agent.");
}
  add("tasks.submit", async (params, context) => {
    fields(params, ["sessionId", "submissionId", "content", "uploadIds", "fileReferences", "responseAnnotations", "rewind", "agentRunId", "spaceContext"]);
    if (typeof params.content !== "string") throw new HostRequestError("Task content must be text");
    const sessionId = stringParam(params, "sessionId", 128), submissionId = stringParam(params, "submissionId", 128);
    if (config.defaultModel === undefined) {
      const session = await app.inspectSession?.(sessionId);
      const selection = session?.modelSelection;
      if (!selection || !resolvePublishedModel(config.providers, selection.model, selection.connectionId)) {
        const agentId = session?.ownerAgentId;
        if (!agentId) throw noModel();
        const result = await registry.resolve("agents.get")({ agentId }, context);
        const record = isRecord(result) && result.ok === true ? result.value : null;
        if (!isRecord(record) || record.id !== agentId || record.runnable !== true || record.server || record.origin === "server") throw noModel();
      }
    }
    const agentRunId = params.agentRunId === undefined ? undefined : stringParam(params, "agentRunId", 128);
    let spaceReturn;
    if (params.spaceContext !== undefined) {
      if (!options.desk) throw new HostRequestError("This Host cannot serve Space members");
      const turn = parseSpaceTurnContext(params.spaceContext);
      const space = (await app.inspectSession(sessionId)).space;
      const member = await options.spaceMembers?.get(sessionId);
      if (space?.role !== "worker" || !member || member.spaceId !== space.spaceId) throw new HostError("FORBIDDEN", "Not a visiting Space member");
      spaceReturn = { deviceId: context.deviceId, spaceId: space.spaceId, context: turn };
    }
    let rewind: { runId: string; expectedThroughSeq: number } | undefined;
    if (params.rewind !== undefined) {
      if (!isRecord(params.rewind)) throw new HostRequestError("Invalid rewind");
      fields(params.rewind, ["runId", "expectedThroughSeq"]);
      rewind = { runId: stringParam(params.rewind, "runId", 128), expectedThroughSeq: integerParam(params.rewind, "expectedThroughSeq", Number.MAX_SAFE_INTEGER) };
    }
    // A rewind replaces the edited Turn; any other submission queues behind the Session's work.
    const admit = async (content: RuntimeJsonValue) => {
      if (!rewind) return app.submitTask(sessionId, submissionId, content, agentRunId);
      try { return await app.rewindAndSubmit(sessionId, rewind, submissionId, content, agentRunId); }
      catch (error) { throw rewindHostError(error) ?? error; }
    };
    const ids = params.uploadIds ?? [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new HostRequestError("Invalid attachment list");
    const original = { userInput: params.content, uploadIds: ids as string[], fileReferences: params.fileReferences ?? [], responseAnnotations: params.responseAnnotations ?? [] };
    if (!isRuntimeJsonValue(original)) throw new HostRequestError("Invalid composer value");
    const previous = positions.bySubmission(await app.taskCommand({ sessionId, op: "snapshot" }).then(r => r.snapshot), submissionId);
    if (previous) {
      const stored = previous.content;
      if (!isDeepStrictEqual(isRecord(stored) ? stored.spaceReturn : undefined, spaceReturn)) throw new HostError("CONFLICT", "Submission has a different return route");
      const matches = typeof stored === "string"
        ? stored === params.content && !ids.length && Array.isArray(original.fileReferences) && !original.fileReferences.length && Array.isArray(original.responseAnnotations) && !original.responseAnnotations.length
        : isRecord(stored) && stored.kind === "composer-task" && isRecord(stored.original) && isDeepStrictEqual({ fileReferences: [], responseAnnotations: [], ...stored.original }, original);
      if (!matches) throw new HostError("CONFLICT", "Submission identity already belongs to different content");
      return app.submitTask(sessionId, submissionId, stored, agentRunId);
    }
    const referencesInput = await validateRunReferences({
      inspectSession: id => app.inspectSession(id), readSessionProjection: input => app.readSessionProjection(input),
      async resolveFile(root, path) {
        if (!await workspace(options).registered(root)) throw new HostError("FORBIDDEN", "Session workspace is not published");
        return resolveWorkspaceFileReference(root, path);
      },
    }, { sessionId, fileReferences: params.fileReferences, responseAnnotations: params.responseAnnotations });
    if (!referencesInput.ok) throw new HostError("FORBIDDEN", `Invalid message reference: ${referencesInput.issue.code}`);
    const referenceBlocks: RuntimeJsonValue[] = [...fileReferenceBlocks(referencesInput.fileReferences), ...responseExcerptBlocks(referencesInput.responseAnnotations)];
    if (!params.content.trim() && ids.length === 0 && !referenceBlocks.length) throw new HostRequestError("Task content is empty");
    if (!spaceReturn && !ids.length && !referenceBlocks.length) return admit(params.content);
    const references = ids.length ? await uploads.pin(context.deviceId, sessionId, ids as string[], submissionId) : [];
    const blocks: RuntimeJsonValue[] = params.content ? [{ type: "text", text: params.content }, ...referenceBlocks] : [...referenceBlocks];
    for (const ref of references) {
      const stored = await uploads.resolve(sessionId, ref.id);
      blocks.push({ type: "artifact", artifact: { artifactId: ref.id, mediaType: stored.mediaType }, label: ref.name });
    }
    const total = references.reduce((sum, file) => sum + file.size, 0);
    const progress = (state: "submitting" | "finished") => {
      if (references.length) registry.publish({ kind: "hostUploadProgress", payload: { sessionId, submissionId, bytes: total, total, state } }, context.connectionId);
    };
    progress("submitting");
    try {
      return await admit({ kind: "composer-task", original, prepared: blocks, ...(spaceReturn ? { spaceReturn } : {}) });
    } finally { progress("finished"); }
  });
  add("tasks.lookup", async (params) => {
    fields(params, ["sessionId", "submissionId"]); const submissionId = stringParam(params, "submissionId", 128);
    const result = await app.taskCommand({ sessionId: stringParam(params, "sessionId", 128), op: "snapshot" });
    return { task: positions.bySubmission(result.snapshot, submissionId) ?? null, revision: result.snapshot.revision };
  });
  add("tasks.command", async (params) => {
    return app.taskCommand(taskCommand(params, config));
  });
});
