import { resolvePublishedModel } from "@actspace/settings";
import { fileReferenceBlocks, MODEL_SPEEDS, responseExcerptBlocks } from "@actspace/shared";
import { validateRunReferences } from "@actspace/shared/composer-reference-validation";
import { resolveWorkspaceFileReference } from "../node-ports/workspace-file-reference.js";
import { isDeepStrictEqual } from "node:util";
import { isRuntimeJsonValue, type RuntimeJsonValue, type TaskCommand, type TaskConfiguration, type TaskRewind } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, integerParam, isRecord, stringParam } from "@actspace/shared/host-protocol";
import { trustedDesktop } from "../server.js";
import type { HostConfig } from "../config.js";

import { defineHostPlugin, fields, isHandSession, workspace, type Params } from "./plugin.js";
import { checkChatTaskSize, type ChatFile } from "../chat-attachments.js";
import { TaskPositions } from "../task-positions.js";
import { admitAgent } from "../agent-admission.js";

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
  fields(input, ["connectionId", "model", "durationMs", "deadline", "thinkingEnabled", "speed", "reasoningEffort", "selectedSkillIds"]);
  if (input.connectionId !== undefined) stringParam(input, "connectionId", 128);
  const model = typeof input.model === "string" ? resolvePublishedModel(config.providers, input.model,
    typeof input.connectionId === "string" ? input.connectionId : undefined) : undefined;
  if (input.model !== undefined && input.model !== null && !model) throw new HostRequestError("Model is not published by this Host");
  for (const key of ["durationMs", "deadline"]) if (input[key] !== undefined) integerParam(input, key, Number.MAX_SAFE_INTEGER);
  if (input.thinkingEnabled !== undefined && typeof input.thinkingEnabled !== "boolean") throw new HostRequestError("Invalid thinkingEnabled");
  if (input.speed !== undefined && !MODEL_SPEEDS.some(speed => speed === input.speed)) throw new HostRequestError("Invalid speed");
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
  add("tasks.submit", async (params, context) => {
    fields(params, ["sessionId", "submissionId", "content", "uploadIds", "fileReferences", "responseAnnotations", "rewind", "agentRunId"]);
    if (typeof params.content !== "string") throw new HostRequestError("Task content must be text");
    const sessionId = stringParam(params, "sessionId", 128), submissionId = stringParam(params, "submissionId", 128);
    const agentRunId = params.agentRunId === undefined ? undefined : stringParam(params, "agentRunId", 128);
    let rewind: TaskRewind | undefined;
    if (params.rewind !== undefined) {
      if (!isRecord(params.rewind)) throw new HostRequestError("Invalid rewind");
      fields(params.rewind, ["runId", "expectedThroughSeq", "expectedHistoryGeneration", "configuration"]);
      const requested = params.rewind.configuration;
      let choice: TaskRewind["configuration"];
      if (requested !== undefined) {
        if (!trustedDesktop(context)) throw new HostError("FORBIDDEN", "Local desktop required");
        if (!isRecord(requested)) throw new HostRequestError("Invalid rewind configuration");
        fields(requested, ["model", "thinkingEnabled", "speed", "reasoningEffort"]);
        const checked = configuration(requested, config);
        if (!checked.model || typeof checked.thinkingEnabled !== "boolean" ||
            (checked.reasoningEffort !== undefined && typeof checked.reasoningEffort !== "string")) throw new HostRequestError("Invalid rewind model");
        choice = { ...checked, model: checked.model, thinkingEnabled: checked.thinkingEnabled };
      }
      rewind = {
        ...(choice && { configuration: choice }),
        runId: stringParam(params.rewind, "runId", 128),
        expectedThroughSeq: integerParam(params.rewind, "expectedThroughSeq", Number.MAX_SAFE_INTEGER),
        ...(params.rewind.expectedHistoryGeneration === undefined ? {} : {
          expectedHistoryGeneration: integerParam(params.rewind, "expectedHistoryGeneration", Number.MAX_SAFE_INTEGER),
        }),
      };
    }
    // Only a validated, published local edit can supply a model missing from this old session.
    const session = await app.inspectSession?.(sessionId);
    const selection = session?.modelSelection;
    await admitAgent(registry, context, session?.ownerAgentId, rewind?.configuration !== undefined || config.defaultModel !== undefined ||
      !!(selection && resolvePublishedModel(config.providers, selection.model, selection.connectionId)));
    const ids = params.uploadIds ?? [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new HostRequestError("Invalid attachment list");
    const original = { userInput: params.content, uploadIds: ids as string[], fileReferences: params.fileReferences ?? [], responseAnnotations: params.responseAnnotations ?? [] };
    if (!isRuntimeJsonValue(original)) throw new HostRequestError("Invalid composer value");
    const snapshot = await app.taskCommand({ sessionId, op: "snapshot" }).then(r => r.snapshot);
    // A rewind replaces the edited Turn; any other submission queues behind the Session's work.
    const admit = async (content: RuntimeJsonValue) => {
      const onAccepted = isHandSession(options, sessionId) ? undefined : options.computerUse?.admit(context, sessionId);
      const authority = onAccepted ? [onAccepted] as const : [] as const;
      if (!rewind) return app.submitTask(sessionId, submissionId, content, agentRunId, ...authority);
      try { return await app.rewindAndSubmit(sessionId, rewind, submissionId, content, agentRunId, ...authority); }
      catch (error) { throw rewindHostError(error) ?? error; }
    };
    const previous = positions.bySubmission(snapshot, submissionId);
    if (previous) {
      const stored = previous.content;
      const matches = typeof stored === "string"
        ? stored === params.content && !ids.length && Array.isArray(original.fileReferences) && !original.fileReferences.length && Array.isArray(original.responseAnnotations) && !original.responseAnnotations.length
        : isRecord(stored) && stored.kind === "composer-task" && isRecord(stored.original) && isDeepStrictEqual({ fileReferences: [], responseAnnotations: [], ...stored.original }, original);
      if (!matches) throw new HostError("CONFLICT", "Submission identity already belongs to different content");
      return app.submitTask(sessionId, submissionId, stored, agentRunId);
    }
    // Reject known stale edits before pinning uploads. The application checks again under its hold.
    if (rewind && session?.historyGeneration !== undefined &&
        ((rewind.expectedHistoryGeneration ?? 0) !== session.historyGeneration || rewind.expectedThroughSeq > session.throughJournalSeq)) {
      throw new HostError("CONFLICT", "REWIND_CONFLICT");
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
    if (!ids.length && !referenceBlocks.length) return admit(params.content);
    const chat = (session?.agentMode ?? session?.agentForm) === "chat";
    const blocks: RuntimeJsonValue[] = params.content ? [{ type: "text", text: params.content }, ...referenceBlocks] : [...referenceBlocks];
    const task = { kind: "composer-task", original, prepared: blocks };
    const appendFile = (ref: { id: string; name: string }, { mediaType, text }: ChatFile) => {
      blocks.push({ type: "artifact", artifact: { artifactId: ref.id, mediaType }, label: ref.name,
        ...(text !== undefined ? { text } : {}) });
    };
    const references = ids.length ? await uploads.pin(
      context.deviceId, sessionId, ids as string[], submissionId, chat ? "chat" : "reference",
      files => {
        for (const ref of files) appendFile(ref, ref.chat);
        if (files.some(ref => ref.chat.text !== undefined)) checkChatTaskSize(task);
      },
    ) : [];
    if (!chat) {
      for (const ref of references) appendFile(ref, await uploads.resolve(sessionId, ref.id));
    }
    const total = references.reduce((sum, file) => sum + file.size, 0);
    const progress = (state: "submitting" | "finished") => {
      if (references.length) registry.publish({ kind: "hostUploadProgress", payload: { sessionId, submissionId, bytes: total, total, state } }, context.connectionId);
    };
    progress("submitting");
    try {
      const accepted = await admit(task);
      // The task is in the ledger, so the next start has nothing to check for its uploads. The submission stands
      // either way: a failure here costs that check, and a failed write is reported by the upload maintenance.
      if (ids.length) await uploads.confirm(ids as string[]).catch(() => {});
      return accepted;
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
