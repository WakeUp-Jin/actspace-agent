import { useMemo } from "react";
import type { MessageBlock, SessionEvent, SessionRecord } from "@actspace/shared";
import type { ClientSessionStore } from "@actspace/client/sessions";
import { useChatSessionRecord } from "./session-store";
import { selectTranscriptStructure } from "./live-runs/transcript-tail";
import { useLiveRunSelect, type LiveRunStore, type LiveRunView } from "./live-runs/live-run-store";
import { useSessionLocalState, type SessionLocalState, type SessionLocalStore } from "./session-local-store";
import type { CompactionBlock } from "@actspace/client/live";
import { mergeTranscript } from "./transcript";
import { tagToolOrigins } from "./tool-origin";

const EMPTY_EVENTS: SessionEvent[] = [];
export const selectCompactionFailure = (state: SessionLocalState) => state.compactionFailure ?? null;
export const selectRewindFromSeq = (state: SessionLocalState) => state.rewinding?.fromSeq;

export type SessionTranscript = {
  readonly sessionRecord: SessionRecord | null;
  readonly historyBefore: number | null;
  readonly live: LiveRunView;
  /** durable、live 和本地块合并后的完整消息序列（规则见 transcript.ts）。 */
  readonly messages: MessageBlock[];
  readonly isCompacting: boolean;
};

/** durable 记录、live run 和本地块合并成完整消息序列（规则见 transcript.ts）。引用随输入变化，输入不变则不变。 */
export function useMergedMessages(sessionRecord: SessionRecord | null, live: LiveRunView, compactionFailure: CompactionBlock | null, rewindFromSeq?: number, sessionStore?: ClientSessionStore): MessageBlock[] {
  const persistedEvents = sessionRecord?.events ?? EMPTY_EVENTS;
  const { blocks, runId, recovered, isStreaming } = live;
  // 远端工具块的 origin 只在持久化块上挂一次（输入不变就不重算），不进每帧的合并。
  const durableBlocks = useMemo(
    () => sessionRecord?.messageBlocks ? tagToolOrigins(persistedEvents, sessionRecord.messageBlocks) : undefined,
    [sessionRecord?.messageBlocks, persistedEvents],
  );
  const journal = recovered && sessionRecord ? sessionStore?.peek(sessionRecord.meta.id)?.window?.events : undefined;
  return useMemo<MessageBlock[]>(() => mergeTranscript(
    { blocks: durableBlocks, events: persistedEvents, journal },
    { blocks, runId, recovered },
    { compactionFailure: compactionFailure ?? undefined, isStreaming, rewindFromSeq },
  ), [durableBlocks, persistedEvents, journal, blocks, runId, recovered, compactionFailure, isStreaming, rewindFromSeq]);
}

/**
 * 一个会话的消息序列：右栏的侧边对话用它；主会话的 App 把订阅拆开了（见 transcript-context.tsx）。
 * cell 只在 useChatSessionRecord 里读取，不进调用方的作用域（理由见 useChatSessionRecord）。
 */
export function useSessionTranscript(
  stores: { readonly sessionStore: ClientSessionStore; readonly liveRuns: LiveRunStore; readonly localStore: SessionLocalStore },
  sessionId: string | null,
  workspaceRoot: string | undefined,
  mode: "full" | "separate-tail" = "full",
): SessionTranscript {
  const { sessionRecord, historyBefore } = useChatSessionRecord(stores.sessionStore, sessionId, workspaceRoot);
  const select = useMemo(() => mode === "separate-tail" ? selectTranscriptStructure(sessionRecord) : (view: LiveRunView) => view, [mode, sessionRecord]);
  const live = useLiveRunSelect(stores.liveRuns, sessionId, select);
  const compactionFailure = useSessionLocalState(stores.localStore, sessionId, selectCompactionFailure);
  const rewindFromSeq = useSessionLocalState(stores.localStore, sessionId, selectRewindFromSeq);
  const messages = useMergedMessages(sessionRecord, live, compactionFailure, rewindFromSeq, stores.sessionStore);
  const isCompacting = live.blocks.some((block) => block.kind === "context_compaction" && block.status === "running");
  return { sessionRecord, historyBefore, live, messages, isCompacting };
}
