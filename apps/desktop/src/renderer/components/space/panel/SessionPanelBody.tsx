import { Suspense, useMemo } from "react";
import { useChatSessionRecord } from "../../../session/session-store";
import { SubagentsPanel } from "../../lazy-pages";
import { editedMarkdownPaths } from "../../right-panel/docs/docs-tree-model";
import { DocsPanel } from "../../right-panel/docs/DocsPanel";
import { ContextPanel } from "../../right-panel/context/ContextPanel";
import { ReviewRenderView } from "../../right-panel/ReviewRenderView";
import { useSideChatRuntime } from "../../right-panel/side-chat/side-chat-runtime";
import { useRightPanel } from "../../right-panel/RightPanelContext";
import { localExecutionRoot } from "../../../target/run-target";
import { useRunTargetContext } from "../../../target/run-target-context";
import type { SessionPanelKind } from "../model/view-store";

const NO_PATHS: readonly string[] = [];

/** 会话面板的内容：跟着当前标签的那条会话走（协调 Agent 标签用协调会话，成员标签用该成员的会话）。 */
export function SessionPanelBody({ kind, sessionId }: { kind: SessionPanelKind; sessionId: string }) {
  const runtime = useSideChatRuntime();
  if (!runtime) return null;
  return <Body kind={kind} sessionId={sessionId} sessionStore={runtime.sessionStore} />;
}

function Body({ kind, sessionId, sessionStore }: { kind: SessionPanelKind; sessionId: string; sessionStore: NonNullable<ReturnType<typeof useSideChatRuntime>>["sessionStore"] }) {
  const { sessionRecord } = useChatSessionRecord(sessionStore, sessionId, undefined);
  const workspaceRoot = sessionRecord?.meta.workspaceRoot;
  // 文档面板和点文件名一样按执行根找（工作树成员是它的工作树）。
  const executionRoot = localExecutionRoot(useRunTargetContext().target);
  const editedPaths = useMemo(() => editedMarkdownPaths(NO_PATHS, executionRoot), [executionRoot]);
  const { tabs } = useRightPanel();
  const subagents = tabs.find((tab) => tab.kind === "subagents");
  switch (kind) {
    case "review": return <ReviewRenderView key={sessionId} workspaceRoot={workspaceRoot} sessionId={sessionId} />;
    case "context": return <ContextPanel key={sessionId} sessionId={sessionId} contextState={sessionRecord?.contextState ?? null} workspaceRoot={workspaceRoot} />;
    case "subagents": return <Suspense fallback={null}><SubagentsPanel key={sessionId} sessionId={sessionId} focus={subagents?.kind === "subagents" && subagents.sessionId === sessionId ? subagents.focus : undefined} /></Suspense>;
    // 会话记录还没读到时不知道根在哪：先挂上会被当成换根，把刚选中的那篇清掉。
    case "files": return sessionRecord ? <DocsPanel workspaceRoot={executionRoot} editedPaths={editedPaths} /> : null;
  }
}
