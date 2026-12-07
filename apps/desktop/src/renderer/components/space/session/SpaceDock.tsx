import { useCallback, useMemo, useState } from "react";
import type { ComposerMode, ModelSelectionId } from "@actspace/shared";
import { useOptionalSessionProjection } from "../../../session";
import { useSessionLocalState, type SessionLocalState } from "../../../session/session-local-store";
import type { SessionTranscript } from "../../../session/use-session-transcript";
import { Composer, type ComposerSendOptions } from "../../Composer";
import { useSessionDrafts } from "../../composer/composer-context";
import { userInputHistory } from "../../conversation/turns";
import type { SideChatRuntimeValue } from "../../right-panel/side-chat/side-chat-runtime";
import { PermissionModeControl } from "../../workbench/PermissionModeControl";
import { ApprovalTray } from "../dock/ApprovalTray";
import { StatusPills } from "../dock/StatusPills";
import { awaitingElsewhere, useApprovalQueue } from "../dock/use-approval-queue";
import { COORD_TAB, tabInfo, type TabKey } from "../model/space-selectors";
import { useSpaceModel } from "../model/space-store-registry";
import { viewActions } from "../model/view-store";
import { engineOfAgentId } from "../roster/engine-agent";
import { ArchivedBanner } from "./ArchivedBanner";
import { SpaceStatusRow } from "./SpaceStatusRow";
import { useSpaceAgentModel } from "./use-space-agent-model";

const selectDraft = (state: SessionLocalState) => state.draft ?? null;
const selectSkills = (state: SessionLocalState) => state.composer?.selectedSkills;
const NO_SKILLS: string[] = [];

const MODEL_HINT = "改的是这个 Agent 的模型，所有地方都生效。";
const COORD_MODEL_HINT = "改的是协调 Agent 的模型，来自 Space 设置。";

/**
 * 输入区（规范第 9 节），从上到下：审批托盘、状态胶囊行、输入框、状态行。
 * 已归档：整个输入区换成横幅。模型入口只有输入框右侧那一个，改的是这个 Agent 本身（协调 Agent 改 Space 的协调模型）。
 */
export function SpaceDock({ spaceId, tabKey, sessionId, runtime, transcript, onSent }: {
  spaceId: string;
  tabKey: TabKey;
  sessionId: string;
  runtime: SideChatRuntimeValue;
  transcript: SessionTranscript;
  onSent: () => void;
}) {
  const { localStore, send, abort, setMode } = runtime;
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
  const onSend = useCallback((text: string, options: ComposerSendOptions) => {
    onSent();
    return send(sessionId, text, options);
  }, [send, sessionId, onSent]);
  const onAbort = useCallback(() => abort(sessionId), [abort, sessionId]);
  const onModeChange = useCallback((next: ComposerMode) => setMode(sessionId, next), [setMode, sessionId]);
  const openContext = useCallback(() => {
    viewActions.setPanelOpen(true);
    viewActions.openSessionPanel(spaceId, tabKey, "context");
  }, [spaceId, tabKey]);
  const agentModel = useSpaceAgentModel(spaceId, tabKey);
  // 外部引擎成员：没有模型切换，状态行只留本机和权限。
  const isEngine = engineOfAgentId(info?.agentId) !== undefined;

  const queue = useApprovalQueue(spaceId, tabKey);
  const elsewhere = awaitingElsewhere(queue.items, tabKey);
  const [trayOpen, setTrayOpen] = useState(false);
  const notice = runtime.notice?.sessionId === sessionId ? runtime.notice.text : null;

  const permissionControl = mode !== "chat" && snapshot ? (
    <PermissionModeControl
      sessionId={sessionId}
      mode={snapshot.permissionMode ?? "default"}
      disabled={false}
      onChanged={async () => { await projection?.bridge?.refreshRelated(sessionId); }}
    />
  ) : null;

  if (!detail || !info) return null;
  if (archived) {
    return <div className="shrink-0 pb-3 pt-1"><ArchivedBanner spaceId={spaceId} spaceName={detail.space.name} /></div>;
  }

  const isCoordinator = tabKey === COORD_TAB;
  const placeholder = isCoordinator
    ? detail.members.length > 0 ? "对协调 Agent 说，它会派给合适的人…" : "说一件事，协调 Agent 会从名册里拉人…"
    : `直接对${info.name}说…`;
  const showTray = trayOpen && elsewhere.length > 0;

  return (
    <div className="shrink-0 pb-3 pt-1">
      {/* 和输入框同宽（Composer 的 COMPOSER_WRAP_CLASS），托盘和输入框同边；胶囊行自己缩进 12px，和状态行同一条线；和输入框之间留 10px，没有胶囊时整块不占位。 */}
      <div className="mx-auto flex w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),var(--conversation-content-width))] flex-col gap-2 pb-2.5 empty:hidden max-[600px]:w-[calc(100%_-_36px)]">
        {showTray ? (
          <ApprovalTray
            items={elsewhere}
            onView={(item) => viewActions.openTab(spaceId, item.tabKey)}
            onDecide={(item, decision) => queue.decide(item, decision)}
          />
        ) : null}
        <StatusPills
          spaceId={spaceId}
          currentTab={tabKey}
          awaitingCount={elsewhere.length}
          trayOpen={showTray}
          onToggleTray={() => setTrayOpen((open) => !open)}
        />
      </div>
      <Composer
        surface="followup"
        sessionId={sessionId}
        placeholder={placeholder}
        modelHint={isCoordinator ? COORD_MODEL_HINT : MODEL_HINT}
        contextSnapshot={sessionRecord?.contextSnapshot ?? null}
        contextState={sessionRecord?.contextState ?? null}
        statusNotice={notice}
        statusRow={
          <SpaceStatusRow
            local={!isCoordinator}
            permissionControl={permissionControl}
            snapshot={sessionRecord?.contextSnapshot ?? null}
            onOpenContext={isEngine ? undefined : openContext}
          />
        }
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
    </div>
  );
}
