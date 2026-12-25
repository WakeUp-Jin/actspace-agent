import { useCallback, useEffect, useMemo, type ComponentProps } from "react";
import type { ComposerMode, ModelSelectionId } from "@actspace/shared";
import { sendSpaceMember, setSpaceMemberPermission, stopSpaceMember, updateSpace } from "../../../api/spaces";
import { useOptionalSessionProjection } from "../../../session";
import { useSessionLocalState, type SessionLocalState } from "../../../session/session-local-store";
import type { SessionTranscript } from "../../../session/use-session-transcript";
import { isLocalSession } from "../../../target/locate-session";
import { DEFAULT_RUN_TARGET, RunTargetContext, useRunTargetContext } from "../../../target/run-target-context";
import { Composer, type ComposerSendOptions } from "../../Composer";
import { useMessageQueue } from "../../composer/use-message-queue";
import { useSessionDrafts } from "../../composer/composer-context";
import { userInputHistory } from "../../conversation/turns";
import type { SideChatRuntimeValue } from "../../right-panel/side-chat/side-chat-runtime";
import { PermissionModeControl, type PermissionSave } from "../../workbench/PermissionModeControl";
import { DockTray } from "../dock/DockTray";
import { COORD_TAB, tabInfo, type TabKey } from "../model/space-selectors";
import { useSpaceModel } from "../model/space-store-registry";
import { isRemoteMember, recordPermissionReceipt, useEffectivePermission } from "../model/remote-member";
import { viewActions } from "../model/view-store";
import { hasNarrowInput } from "../roster/engine-agent";
import { notifySpace } from "../toast/space-toast";
import { ArchivedBanner } from "./ArchivedBanner";
import { ServerPlace } from "./ServerMemberHeaderParts";
import { SpaceStatusRow } from "./SpaceStatusRow";
import { useSpaceAgentModel } from "./use-space-agent-model";

const selectDraft = (state: SessionLocalState) => state.draft ?? null;
const selectSkills = (state: SessionLocalState) => state.composer?.selectedSkills;
const NO_SKILLS: string[] = [];

/**
 * 输入区（规范第 9 节），从上到下：审批托盘、状态胶囊行、输入框、状态行。
 * 已归档：整个输入区换成横幅。模型入口只有输入框右侧那一个，改的是这个 Agent 本身（协调 Agent 改 Space 的协调模型）。
 */
export function SpaceDock({ spaceId, tabKey, sessionId, runtime, transcript, onSent, onOpenAttachmentPreview }: {
  spaceId: string;
  tabKey: TabKey;
  sessionId: string;
  runtime: SideChatRuntimeValue;
  transcript: SessionTranscript;
  onSent: () => void;
  onOpenAttachmentPreview?: ComponentProps<typeof Composer>["onOpenAttachmentPreview"];
}) {
  const { localStore, send, abort, setMode, queue } = runtime;
  const model = useSpaceModel(spaceId);
  const detail = model.detail;
  const info = detail ? tabInfo(detail, tabKey) : null;
  const archived = detail?.space.state === "archived";
  const projection = useOptionalSessionProjection();
  const snapshot = projection?.sessionId === sessionId ? projection.cell?.snapshot ?? null : null;
  const { sessionRecord, live, isCompacting, messages } = transcript;
  const mode: ComposerMode = snapshot?.agentMode ?? sessionRecord?.meta.agentMode ?? "agent";
  const inputHistory = useMemo(() => userInputHistory(messages), [messages]);
  const workspaceRoot = sessionRecord?.meta.workspaceRoot;

  const drafts = useSessionDrafts(localStore, sessionId);
  const draftRestore = useSessionLocalState(localStore, sessionId, selectDraft);
  const selectedSkills = useSessionLocalState(localStore, sessionId, selectSkills) ?? NO_SKILLS;
  const onSelectedSkillsChange = useCallback((skills: string[]) => {
    localStore.update(sessionId, (state) => ({ ...state, composer: { mode: state.composer?.mode ?? mode, selectedSkills: skills } }));
  }, [localStore, sessionId, mode]);
  // 远程成员：输入、停止、改权限都由所属 Space 发起调用（带请求号、留调用记录），不直接对对方那条会话说话。
  const remoteMember = info?.member && isRemoteMember(info.member) ? info.member : null;
  const remoteAgentId = remoteMember?.agentId;
  const onSend = useCallback(async (text: string, options: ComposerSendOptions) => {
    onSent();
    if (remoteAgentId === undefined) return send(sessionId, text, options);
    try {
      await sendSpaceMember(spaceId, remoteAgentId, text, crypto.randomUUID());
    } catch (error) {
      const message = error instanceof Error ? error.message : "发送失败，请稍后重试。";
      notifySpace(message);
      throw error;
    }
  }, [send, sessionId, onSent, remoteAgentId, spaceId]);
  const onAbort = useCallback(() => {
    if (remoteAgentId === undefined) return abort(sessionId);
    void stopSpaceMember(spaceId, remoteAgentId).catch((error: unknown) => notifySpace(error instanceof Error ? error.message : "停止失败，请稍后重试。"));
  }, [abort, sessionId, remoteAgentId, spaceId]);
  const onModeChange = useCallback((next: ComposerMode) => setMode(sessionId, next), [setMode, sessionId]);
  const openContext = useCallback(() => {
    viewActions.setPanelOpen(true);
    viewActions.openSessionPanel(spaceId, tabKey, "context");
  }, [spaceId, tabKey]);
  // 本机的协调 Agent 运行中仍可追问：消息进它自己会话的队列。
  const queueSessionId = tabKey === COORD_TAB && !archived && isLocalSession(sessionId) ? sessionId : null;
  useEffect(() => { if (queueSessionId) queue.refresh(queueSessionId); }, [queue, queueSessionId]);
  const messageQueue = useMessageQueue({ localStore, runtime: queue, sessionId: queueSessionId, running: live.isStreaming, isCompacting, coordinator: true });
  // 主栏可能正选着一台连不上的服务器。本机会话的输入框不受它限制。
  const mainRunTarget = useRunTargetContext();
  const runTarget = isLocalSession(sessionId) ? DEFAULT_RUN_TARGET : mainRunTarget;
  const agentModel = useSpaceAgentModel(spaceId, tabKey);
  // 外部引擎成员和服务器成员：没有模型切换，状态行只留本机和权限。
  const isEngine = hasNarrowInput(info?.agentId);

  // 远程成员的权限以服务按版本回的收据为准（托盘点「完全权限」后收紧到的值），不是自己猜的。
  const effective = useEffectivePermission(info?.member ?? null);
  const savePermission = useMemo<PermissionSave | undefined>(() => {
    const binding = remoteMember?.binding;
    if (!remoteMember || !binding) return undefined;
    const version = effective?.version ?? remoteMember.permissionVersion ?? 0;
    return async (next) => {
      try {
        const receipt = await setSpaceMemberPermission(spaceId, remoteMember.agentId, next, version);
        recordPermissionReceipt(binding, receipt);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "保存失败，请稍后重试。" };
      }
    };
  }, [remoteMember, effective?.version, spaceId]);
  const notice = runtime.notice?.sessionId === sessionId ? runtime.notice.text : null;

  if (!detail || !info) return null;
  if (archived) {
    return <div className="shrink-0 pb-3 pt-1"><ArchivedBanner spaceId={spaceId} spaceName={detail.space.name} /></div>;
  }

  const isCoordinator = tabKey === COORD_TAB;
  // 协调页改整个 Space，当前档位由 space-changed 同步，不依赖协调会话的快照。
  const permissionControl = isCoordinator ? (
    <PermissionModeControl
      key={spaceId}
      sessionId={sessionId}
      scope="space"
      mode={detail.space.memberPermission ?? "auto-review"}
      disabled={false}
      save={async (memberPermission) => {
        await updateSpace(spaceId, { memberPermission });
        return { ok: true };
      }}
    />
  ) : mode !== "chat" && snapshot ? (
    <PermissionModeControl
      key={sessionId}
      sessionId={sessionId}
      memberName={info.name}
      mode={effective?.mode ?? snapshot.permissionMode ?? "default"}
      disabled={false}
      {...(savePermission ? { save: savePermission } : {})}
      settledKey={`${remoteMember?.remote?.connection ?? ""}:${remoteMember?.remote?.version ?? ""}`}
      onChanged={async () => { await projection?.bridge?.refreshRelated(sessionId); }}
    />
  ) : null;

  const placeholder = isCoordinator
    ? detail.members.length > 0 ? "对协调 Agent 说，它会派给合适的人…" : "说一件事，协调 Agent 会从名册里拉人…"
    : `直接对${info.name}说…`;

  return (
    <div className="shrink-0 pb-3 pt-1">
      <DockTray spaceId={spaceId} tabKey={tabKey} />
      <RunTargetContext.Provider value={runTarget}>
      <Composer
        surface="followup"
        onOpenAttachmentPreview={onOpenAttachmentPreview}
        sessionId={sessionId}
        placeholder={placeholder}
        contextSnapshot={sessionRecord?.contextSnapshot ?? null}
        contextState={sessionRecord?.contextState ?? null}
        statusNotice={notice}
        statusRow={
          <SpaceStatusRow
            local={!isCoordinator}
            place={remoteMember ? <ServerPlace member={remoteMember} /> : undefined}
            permissionControl={permissionControl}
            snapshot={sessionRecord?.contextSnapshot ?? null}
            onOpenContext={isEngine ? undefined : openContext}
          />
        }
        messageQueue={queueSessionId ? messageQueue : undefined}
        isStreaming={live.isStreaming}
        isAborting={live.isAborting}
        isCompacting={isCompacting}
        onSend={onSend}
        onAbort={live.isStreaming ? onAbort : undefined}
        models={runtime.models}
        engine={isEngine}
        defaultModelId={runtime.defaultModelId}
        selectedModelId={agentModel.selectedModelId as ModelSelectionId | undefined}
        onSelectedModelChange={agentModel.onChange}
        mode={mode}
        onModeChange={onModeChange}
        selectedSkills={selectedSkills}
        onSelectedSkillsChange={onSelectedSkillsChange}
        selectedWorkspaceRoot={workspaceRoot}
        draftRestore={draftRestore}
        {...drafts}
        inputHistory={inputHistory}
        onExpandContext={isEngine ? undefined : openContext}
      />
      </RunTargetContext.Provider>
    </div>
  );
}
