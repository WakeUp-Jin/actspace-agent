import { useMemo, useRef, type ReactNode } from "react";
import type { MessageBlock, SessionRecord } from "@actspace/shared";
import { ActiveSessionContext, type ActiveSessionValue } from "../../../session/active-session-context";
import { TranscriptStoreProvider, type TranscriptStore } from "../../../session/transcript-context";
import { locateSession } from "../../../target/locate-session";
import { capabilitiesOf, type RunTarget } from "../../../target/run-target";
import { RunTargetContext, useRunTargetContext, type RunTargetValue } from "../../../target/run-target-context";
import { ChatMarkdownHostProvider } from "../../conversation/ChatMarkdownHostProvider";
import { RightPanelStoreProvider } from "../../right-panel/RightPanelContext";
import { spaceRightPanel } from "../model/space-right-panel";
import type { TabKey } from "../model/space-selectors";

const NO_MESSAGES: MessageBlock[] = [];
const never = () => () => undefined;

/**
 * Space 一个标签里「点文件」要用的那几样，换成这个标签自己的：右栏是它那一套，执行根、本机还是远端、
 * 附件都按它的会话算。里面的组件照常读这几个 Context，不用知道自己在 Space 里。
 * 输入区不包在里面：它的运行位置等规则不归这里管。
 */
export function SpaceFileScope({ spaceId, tabKey, sessionId, record, messages: sessionMessages, children }: {
  spaceId: string;
  tabKey: TabKey;
  sessionId: string;
  /** 这条会话读到的记录和消息，由外面读好传进来。 */
  record: SessionRecord | null;
  messages: MessageBlock[] | undefined;
  children: ReactNode;
}) {
  const workspaceRoot = record?.meta.workspaceRoot;
  const worktree = record?.meta.worktree;
  const outer = useRunTargetContext();
  const runTarget = useMemo<RunTargetValue>(() => {
    const location = locateSession(sessionId);
    const target: RunTarget = location.kind === "remote" ? { kind: "remote", hostId: location.hostId, hostName: location.hostId }
      : location.kind === "invalid" ? { kind: "invalid", key: location.key }
        : { kind: "local", workspaceRoot, worktree };
    return { ...outer, target, capabilities: capabilitiesOf(target), locked: true, selectedWorkspaceRoot: null, execution: undefined };
  }, [outer, sessionId, workspaceRoot, worktree]);
  const activeSession = useMemo<ActiveSessionValue>(() => ({
    sessionId, title: "", contextSnapshot: null, isStreaming: false, isAborting: false, isCompacting: false,
    isSessionReady: true, sendScrollRequestId: 0, composerFocusRequestId: 0,
  }), [sessionId]);
  // 只有点文件时读一次（按文件名找附件），不订阅。
  const messages = useRef(NO_MESSAGES);
  messages.current = sessionMessages ?? NO_MESSAGES;
  const transcript = useMemo<TranscriptStore>(() => ({ get: () => messages.current, subscribe: never }), []);

  return (
    <RightPanelStoreProvider store={spaceRightPanel(spaceId, tabKey)}>
      <RunTargetContext.Provider value={runTarget}>
        <ActiveSessionContext.Provider value={activeSession}>
          <TranscriptStoreProvider store={transcript}>
            <ChatMarkdownHostProvider>{children}</ChatMarkdownHostProvider>
          </TranscriptStoreProvider>
        </ActiveSessionContext.Provider>
      </RunTargetContext.Provider>
    </RightPanelStoreProvider>
  );
}
