import { createHash } from "node:crypto";
import { HostDisconnectedError } from "@actspace/client/host";
import { rewindErrorMessage, type SubmitTaskInput, type TaskSubmissionResult } from "@actspace/shared/runtime-v2";
import { HOST_IPC, isRecord, attachmentRejection } from "@actspace/shared/host-protocol";
import type { ChatAttachmentIssue } from "@actspace/shared";
import type { DesktopRpc } from "../service";
import type { RemoteArtifacts } from "./artifacts";
import { sessionRef, RemoteSessionRouter, attachmentUploadSources } from "./session-router";

type Pending = { hash: string; ids: string[]; uncertain?: boolean; active?: Promise<TaskSubmissionResult> };
function draftIssue(error: unknown, files: SubmitTaskInput["attachments"]): ChatAttachmentIssue | undefined {
  const issue = isRecord(error) && attachmentRejection(error.attachment);
  if (!issue || !files?.length) return;
  if (issue.code === "total_text_too_large") {
    if (files.length !== issue.counts.length) return;
    return { code: issue.code, textCharacterCounts: Object.fromEntries(files.map((file, i) => [file.id, issue.counts[i]!])) };
  }
  const file = files[issue.index];
  return file && { code: issue.code, fileName: file.name, attachmentId: file.id };
}

export class Submissions {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly rpc: DesktopRpc, private readonly router: RemoteSessionRouter, private readonly files: RemoteArtifacts,
    private readonly send: (channel: string, payload: unknown) => void) {}
  async submit(input: SubmitTaskInput): Promise<TaskSubmissionResult> {
    const key = JSON.stringify([input.sessionId, input.submissionId]);
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const state: Pending = this.pending.get(key) ?? { hash, ids: [] };
    if (state.hash !== hash) throw new Error("同一提交编号的内容已更改");
    if (state.active) return state.active;
    this.pending.set(key, state);
    state.active = this.run(input, state).finally(() => {
      state.active = undefined;
      if (this.pending.size > 128) for (const [k, v] of this.pending) if (!v.active) { this.pending.delete(k); break; }
    });
    return state.active;
  }
  private async run(input: SubmitTaskInput, state: Pending): Promise<TaskSubmissionResult> {
    const { sessionId: id, userInput: content, attachments, ...rest } = input;
    const ref = sessionRef(id), { sessionId, hostId } = ref;
    const { submissionId } = input;
    let submitted = false;
    let staged = false;
    try {
      const paths = attachmentUploadSources(ref, attachments);
      const { task } = await this.rpc.request("tasks.lookup", { sessionId, submissionId }, hostId);
      state.uncertain = false;
      if (task && paths.length) {
        const saved = task.content;
        const ids = isRecord(saved) && isRecord(saved.original) ? saved.original.uploadIds : undefined;
        if (!Array.isArray(ids) || !ids.every(id => typeof id === "string") || ids.length !== paths.length) throw new Error("已提交附件不匹配");
        state.ids = ids;
      } else if (!task && paths.length) {
        staged = true;
        await this.router.upload(ref, paths, (bytes, total) => this.send(HOST_IPC.uploadProgress, {
          sessionId: id, submissionId, bytes, total, state: "uploading",
        }), state.ids, undefined, artifact => this.files.read(ref, artifact));
      }
      submitted = true;
      return await this.rpc.request("tasks.submit", { ...rest, sessionId, content, ...(state.ids.length ? { uploadIds: state.ids } : {}) }, hostId);
    } catch (error) {
      const interrupted = error instanceof HostDisconnectedError ||
        (error instanceof Error && error.message.includes("acknowledgement may be unknown"));
      const rejected = !state.uncertain && (!submitted || (isRecord(error) && typeof error.kind === "string"));
      if (submitted) state.uncertain = !rejected;
      if (rejected && staged && !interrupted) {
        await Promise.all(state.ids.splice(0).map(uploadId => this.rpc.request("uploads.abort", { sessionId, uploadId }, hostId).catch(() => {})));
      }
      if (attachments?.length) {
        this.send(HOST_IPC.uploadProgress, { sessionId: id, submissionId, bytes: 0, total: 0, state: "finished" });
      }
      const attachmentIssue = rejected && submitted ? draftIssue(error, attachments) : undefined;
      return { status: "submission-failed", acknowledgement: rejected ? "rejected" : "unknown",
        ...(attachmentIssue ? { attachmentIssue } : {}),
        message: (input.rewind && rejected ? rewindErrorMessage(error) : undefined) ?? (error instanceof Error ? error.message : "提交失败") };
    }
  }
}
