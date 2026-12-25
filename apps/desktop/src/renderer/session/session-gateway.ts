import { formatChatAttachmentIssue, formatComposerReferenceIssue } from "@actspace/shared";
import type { ComposerAttachment, MainAgentForm } from "@actspace/shared";
import type { SubmitTaskInput, TaskConfiguration, TaskRewind, TaskSubmissionFailure, TaskSubmissionResult } from "@actspace/shared/runtime-v2";
import type { ComposerDraftRestore, ComposerSendOptions } from "../components/Composer";
import type { NewSessionInput } from "./session-actions-context";
import type { RunTargetReadiness } from "../target/readiness";
import type { RunTarget } from "../target/run-target";
import type { PendingSubmissionRecord } from "./pending-submission";

/** 发送时的运行目标：新建页决定新会话建在哪里，已有会话只用来判断能否发送。 */
export type SendTarget = {
  readonly target: RunTarget;
  readonly readiness: RunTargetReadiness;
  /** 远端：新建页选的工作区和模型。 */
  readonly remoteWorkspaceId?: string;
  readonly remoteModelId?: string;
  /** 本机：新建页选的工作区。 */
  readonly localWorkspaceRoot?: string | null;
  readonly runLocation?: import("@actspace/shared").SessionRunLocation;
  readonly branch?: string;
  /** 本机：新建页选的全局 Agent；没选就是普通会话。远端会话不带。 */
  readonly agentId?: string;
};

export type SessionGatewayDeps = {
  createSession(input: NewSessionInput): Promise<{ readonly meta: { readonly id: string; readonly agentModeRevision?: number } } | null>;
  setPlanMode(sessionId: string, expectedRevision: number): Promise<unknown>;
  /** 远端会话创建后记下工作区和模型（Host 不返回 workspaceId，03-1；15 T8）。 */
  recordRemoteSession(sessionId: string, prefs: { readonly workspaceId?: string; readonly modelId?: string }): void;
  configure(sessionId: string, configuration: TaskConfiguration): Promise<boolean>;
  submit(input: SubmitTaskInput): Promise<TaskSubmissionResult>;
  pending: {
    read(sessionId: string): PendingSubmissionRecord | null;
    write(sessionId: string, record: Omit<PendingSubmissionRecord, "createdAt">): void;
    clear(sessionId: string): void;
  };
  rememberOptions(sessionId: string, submissionId: string, options: ComposerSendOptions, agentRunId?: string): void;
  forgetOptions(submissionId: string): void;
  /** 第一次提交结果未知、正在用同一标识核对。 */
  notice(sessionId: string, text: string): void;
  /** 提交失败时把正文放回输入框。 */
  restoreDraft(sessionId: string, draft: ComposerDraftRestore): void;
  newSubmissionId(): string;
  now(): number;
};

export type SessionGateway = {
  /** 已有会话直接返回；新建页按运行目标建会话（远端还要 ready）。 */
  ensureSession(sessionId: string | null, send: SendTarget, options: ComposerSendOptions): Promise<string>;
  /**
   * 写 pending 记录 → configure → submit（结果未知时用同一标识再核对一次）。失败时放回草稿并抛错。
   * `agentRunId`：乐观显示用的 run id，Host 用它开始这条任务。`rewind`：从某一轮重来（编辑提问重发）；
   * 这种提交失败时内容回到原地编辑器，不写 pending 记录、不放回下方输入框。
   */
  submit(sessionId: string, text: string, options: ComposerSendOptions, model: string | undefined, extra?: SubmitExtra): Promise<TaskSubmissionResult>;
};

export type SubmitExtra = { readonly agentRunId?: string; readonly rewind?: TaskRewind; readonly coordinator?: CoordinatorTicket };

export type CoordinatorTicket = { id: string; verify?: boolean; agentRunId?: string };

export class CoordinatorFailure extends Error {
  constructor(message: string, readonly uncertain: boolean, readonly agentRunId?: string) { super(message); }
}

// 只约束本机协调者的在途等待。超时后不继续发送后项，提交结果未知时仍用原标识核对。
async function bounded<T>(request: Promise<T>, coordinator?: CoordinatorTicket): Promise<T> {
  if (!coordinator) return request;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("等待提交超时")), 60_000);
  });
  try { return await Promise.race([request, timeout]); }
  finally { clearTimeout(timer); }
}

/** 首发可能已经建好会话。告诉提交者草稿归属，避免再写一份到新建页。 */
export class RestoredDraftError extends Error {
  constructor(message: string, readonly sessionId: string) { super(message); }
}

const NOT_READY = "Host is not ready; your draft has been preserved";
const CONFIGURE_FAILED = "无法更新任务配置，草稿已保留。";
const UNKNOWN = "提交尚未确认，再次发送将核对同一次提交。";

function withoutPreview({ previewUrl: _previewUrl, ...attachment }: ComposerAttachment): ComposerAttachment {
  return attachment;
}

const agentForm = (options: ComposerSendOptions): MainAgentForm => options.mode === "chat" ? "chat" : "agent";

/**
 * 15 T12：App `handleSend` 中「选目标、提交、pending 记录」的部分（03 §2.6）。pending 规则沿用 14 T20：
 * 提交前写入；确认收到或明确被拒绝后清除；结果未知时保留，下次激活会话时恢复为草稿。
 */
export function createSessionGateway(deps: SessionGatewayDeps): SessionGateway {
  const failed = (result: TaskSubmissionResult): result is TaskSubmissionFailure => "status" in result && result.status === "submission-failed";
  return {
    async ensureSession(sessionId, send, options) {
      const { target } = send;
      if (target.kind === "remote" && send.readiness.state !== "ready") throw new Error(NOT_READY);
      if (sessionId) return sessionId;
      const remote = target.kind === "remote";
      const created = await deps.createSession(remote
        ? { hostId: target.hostId, ...(send.remoteWorkspaceId ? { workspaceId: send.remoteWorkspaceId } : {}), agentForm: agentForm(options) }
        : { ...(send.localWorkspaceRoot ? { workspaceRoot: send.localWorkspaceRoot } : {}), ...(send.runLocation ? { runLocation: send.runLocation } : {}), ...(send.branch ? { branch: send.branch } : {}), ...(send.agentId ? { agentId: send.agentId } : {}), agentForm: agentForm(options) });
      if (!created) throw new Error(remote ? "Unable to create remote Session" : "Unable to create Session");
      if (remote) {
        deps.recordRemoteSession(created.meta.id, {
          ...(send.remoteWorkspaceId ? { workspaceId: send.remoteWorkspaceId } : {}),
          ...(send.remoteModelId ? { modelId: send.remoteModelId } : {}),
        });
      }
      if (options.mode === "plan") await deps.setPlanMode(created.meta.id, created.meta.agentModeRevision ?? 0);
      return created.meta.id;
    },

    async submit(sessionId, text, options, model, extra = {}) {
      const submitted = { sessionId, userInput: text, attachments: options.attachments?.map(withoutPreview), fileReferences: options.fileReferences, responseAnnotations: options.responseAnnotations };
      const serialized = JSON.stringify(submitted);
      const rewinding = extra.rewind !== undefined;
      const saved = rewinding ? null : deps.pending.read(sessionId);
      // 同样的内容再次发送时复用 submissionId，让 Runtime 去重。
      const ticket = rewinding ? undefined : extra.coordinator;
      const submissionId = ticket?.id ?? (saved?.content === serialized ? saved.id : deps.newSubmissionId());
      const clear = () => {
        if (!rewinding && deps.pending.read(sessionId)?.id === submissionId) deps.pending.clear(sessionId);
      };
      deps.rememberOptions(sessionId, submissionId, options, extra.agentRunId);
      if (!rewinding) deps.pending.write(sessionId, { content: serialized, id: submissionId, ...(ticket && extra.agentRunId && { agentRunId: extra.agentRunId }), draft: { sessionId, text, attachments: options.attachments?.map(withoutPreview), fileReferences: options.fileReferences, responseAnnotations: options.responseAnnotations } });
      const refuse = (message: string, issues?: Pick<TaskSubmissionFailure, "attachmentIssue" | "referenceIssue">, uncertain = false) => {
        if (rewinding) return new Error(message);
        const error = issues?.attachmentIssue ? formatChatAttachmentIssue(issues.attachmentIssue)
          : issues?.referenceIssue ? formatComposerReferenceIssue(issues.referenceIssue) : message;
        if (ticket) return new CoordinatorFailure(error, uncertain, extra.agentRunId);
        deps.restoreDraft(sessionId, { id: deps.now(), sessionId, text, attachments: options.attachments, fileReferences: options.fileReferences, responseAnnotations: options.responseAnnotations, error, ...issues });
        return new RestoredDraftError(message, sessionId);
      };
      try {
        const selection = options.model === undefined ? {} : { model, thinkingEnabled: options.thinkingEnabled, ...(options.speed ? { speed: options.speed } : {}), reasoningEffort: options.reasoningEffort };
        const configured = await bounded(deps.configure(sessionId, { ...selection, selectedSkillIds: options.selectedSkills }), ticket);
        if (!configured) throw new Error(ticket ? "无法更新任务配置" : CONFIGURE_FAILED);
      } catch (error) {
        if (ticket?.verify) throw refuse(UNKNOWN, undefined, true);
        clear();
        deps.forgetOptions(submissionId);
        const message = error instanceof Error ? error.message : CONFIGURE_FAILED;
        throw refuse(message);
      }
      const dispatch = async (): Promise<TaskSubmissionResult> => {
        try {
          const request = deps.submit({ ...submitted, submissionId, ...(extra.agentRunId ? { agentRunId: extra.agentRunId } : {}), ...(extra.rewind ? { rewind: extra.rewind } : {}) });
          return await bounded(request, ticket);
        } catch { return { status: "submission-failed", acknowledgement: "unknown", message: UNKNOWN }; }
      };
      let result = await dispatch();
      if (failed(result) && result.acknowledgement === "unknown") {
        if (!ticket) deps.notice(sessionId, "提交结果尚未确认，正在用同一标识核对。");
        result = await dispatch();
      }
      if (failed(result)) {
        if (result.acknowledgement === "rejected" || rewinding) {
          clear();
          deps.forgetOptions(submissionId);
        }
        const message = result.acknowledgement === "unknown" ? UNKNOWN : result.message;
        const issues = { ...(result.attachmentIssue ? { attachmentIssue: result.attachmentIssue } : {}), ...(result.referenceIssue ? { referenceIssue: result.referenceIssue } : {}) };
        throw refuse(message, issues, result.acknowledgement === "unknown");
      }
      clear();
      return result;
    },
  };
}
