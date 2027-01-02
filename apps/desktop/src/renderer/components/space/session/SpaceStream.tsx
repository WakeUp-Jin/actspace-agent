import { memo, type ReactNode } from "react";
import type { SpaceMessageFlow } from "@actspace/shared";
import { useTailMessage, type TranscriptTail } from "../../../session/live-runs/transcript-tail";
import { renderMessageList } from "../../conversation/render-message";
import { TurnActions } from "../../conversation/TurnActions";
import { TurnPrompt } from "../../conversation/TurnView";
import { ToolShimmerMode } from "../../messages/ToolLogShimmer";
import { PlainBashRowContext } from "../../messages/BashRunBlock";
import { ReplyStreamingContext, WritingReplyContext } from "../../messages/reply-streaming-context";
import { ToolActivityGroup } from "../../messages/ToolActivityGroup";
import { TurnTail } from "../../turn-tail/TurnTail";
import { Button } from "../../ui/Button";
import type { useRestoreSpacePrompt } from "./use-restore-space-prompt";
import { cn } from "../../ui/cn";
import { ErrorBoundary, RenderFailure } from "../../ui/ErrorBoundary";
import { DispatchGroup } from "../blocks/DispatchGroup";
import { FoldLine } from "../blocks/FoldLine";
import { JoinLine } from "../blocks/JoinLine";
import { KeepCard } from "../blocks/KeepCard";
import { NARRATION_PROSE_CLASS } from "../blocks/quiet-prose";
import { ProposalCard } from "../blocks/ProposalCard";
import { TaskCard } from "../blocks/TaskCard";
import { TimeDivider } from "../blocks/TimeDivider";
import { TrafficRow } from "../blocks/TrafficRow";
import { COORD_TAB, type TabKey } from "../model/space-selectors";
import { ActivitySummary, useStepShimmer } from "./RunningTail";
import { useOpen } from "./open-state";
import type { FlatItem, TrafficItem, ViewItem } from "./space-timeline";
import type { useSpaceOpeners } from "./use-space-openers";

export type StreamContext = {
  readonly spaceId: string;
  readonly liveTail?: TranscriptTail | undefined;
  readonly tabKey: TabKey;
  readonly sessionId: string;
  readonly workspaceRoot: string | undefined;
  readonly mode: SpaceMessageFlow;
  readonly lastTurnId: string | null;
  /** 会话里读到的原文：流水 id → 正文。 */
  readonly received: ReadonlyMap<string, string>;
  /** 会话里发出时的原文：流水 id → 正文。 */
  readonly sent: ReadonlyMap<string, string>;
  readonly openers: ReturnType<typeof useSpaceOpeners>;
  readonly restorePrompt?: ReturnType<typeof useRestoreSpacePrompt>;
  readonly retryReply: (eventId: string) => void;
};

type Item = ViewItem | FlatItem;
type MessageItem = Extract<FlatItem, { kind: "process" | "block" }>;

/** 一条过程行或单独的块。按消息比，没变的行在流式时不重画。 */
const MessageRow = memo(function MessageRow({ item, context }: { item: MessageItem; context: StreamContext }) {
  const { openSubagent, openReadFile, openWorkspaceFile } = context.openers;
  const message = useTailMessage(item.message, context.liveTail);
  const shimmer = useStepShimmer(item.active && "status" in message && message.status === "running" ? item.key : null);
  return (
    <ToolShimmerMode.Provider value={shimmer}>
      {renderMessageList([message], openSubagent, !item.active, openReadFile, openWorkspaceFile)}
    </ToolShimmerMode.Provider>
  );
}, (previous, next) => previous.context.openers === next.context.openers && previous.item === next.item
  && (previous.context.liveTail === next.context.liveTail || (previous.context.liveTail?.message !== previous.item.message && next.context.liveTail?.message !== next.item.message)));

/** 一串挨着的过程行和单独的块：放在同一个 `message-flow` 里，行距和普通会话一样。 */
function MessageRun({ items, context }: { items: readonly MessageItem[]; context: StreamContext }) {
  // 协调 Agent 没当成汇报的文字是过程：和汇报分得开。
  return (
    <div className={cn("message-flow flex min-w-0 flex-col", context.tabKey === COORD_TAB && NARRATION_PROSE_CLASS)}>
      {items.map((item) => <MessageRow key={item.key} item={item} context={context} />)}
    </div>
  );
}

/** 更早的汇报：复制栏收矮，悬停时仍在原位出现，不占一大段空白。 */
const EARLIER_REPORT_CLASS = "-mb-1.5 [&_.turn-actions]:mt-0 [&_.turn-actions]:min-h-0 [&_.turn-action-trigger]:h-5 [&_.turn-action-trigger]:w-6";

function Report({ item, context }: { item: Extract<FlatItem, { kind: "report" }>; context: StreamContext }) {
  const { openSubagent, openReadFile, openWorkspaceFile } = context.openers;
  const message = useTailMessage(item.message, context.liveTail);
  const latest = item.last && item.turnId === context.lastTurnId;
  return (
    <div className={cn("group/assistant-turn min-w-0 pt-2", latest ? "pb-1" : EARLIER_REPORT_CLASS)} data-report>
      <ReplyStreamingContext.Provider value={item.active}>
        <WritingReplyContext.Provider value={item.writing ? item.message.id : null}>
          <div className="message-flow flex min-w-0 flex-col">
            {renderMessageList([message], openSubagent, false, openReadFile, openWorkspaceFile)}
          </div>
        </WritingReplyContext.Provider>
      </ReplyStreamingContext.Provider>
      {item.tail ? <TurnTail turnId={item.turnId} messages={item.turn.messages} sessionId={context.sessionId} workspaceRoot={context.workspaceRoot} /> : null}
      <TurnActions
        allowFork={item.last}
        completeTurn={item.last && Boolean(item.turn.user)}
        revealAlways={latest}
        turnActive={item.active}
        sessionId={context.sessionId}
        assistantMessages={[message]}
      />
    </div>
  );
}

/** 过程收起行：「均衡」里连续的几步，或成员一轮结束后的「过程 · N 步 · X」。 */
function Group({ item, context }: { item: Extract<ViewItem, { kind: "process-group" | "worked" }>; context: StreamContext }) {
  const [open, toggle] = useOpen(item.key);
  const label = item.kind === "process-group" ? item.label || "过程" : undefined;
  const summary = !open && label && item.items[0]?.kind === "process" && item.items[0].active
    ? <ActivitySummary items={item.items} text={label} />
    : label;
  return (
    <ToolActivityGroup
      running={false}
      quietChevron
      open={open}
      onToggle={toggle}
      {...(item.kind === "worked" ? { durationMs: item.durationMs, steps: item.steps } : { label: summary })}
    >
      {open ? <StreamItems items={item.items} context={context} /> : null}
    </ToolActivityGroup>
  );
}

function renderItem(item: Exclude<Item, MessageItem>, context: StreamContext): ReactNode {
  const { spaceId, tabKey, mode, openers } = context;
  const traffic = (row: TrafficItem) => {
    const { event } = row;
    const id = row.reply && event.type === "external" ? event.reply?.id : "entry" in event ? event.entry.id : undefined;
    const sentByMe = id === undefined ? undefined : context.sent.get(id);
    return (
      <TrafficRow
        key={row.key}
        item={row}
        spaceId={spaceId}
        tabKey={tabKey}
        mode={mode}
        fullText={sentByMe ?? (id === undefined || row.reply ? undefined : context.received.get(id))}
        onRetry={context.retryReply}
        onOpenWorkspaceFile={openers.openWorkspaceFile}
      />
    );
  };
  switch (item.kind) {
    case "divider": return <TimeDivider at={item.at} />;
    case "prompt": {
      const prompt = <TurnPrompt turn={item.turn} editable={false} onOpenAttachmentPreview={openers.openAttachment} sessionId={context.sessionId} onOpenSubagent={openers.openSubagent} />;
      const { user } = item.turn;
      const action = context.restorePrompt;
      if (!action || !user || user.sourceSeq === undefined) return prompt;
      return (
        <div className="min-w-0">
          {prompt}
          <div className="-mt-3 flex justify-end">
            <Button variant="ghost" size="xs" disabled={action.loadingId !== null} busy={action.loadingId === user.id}
              onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}
              onClick={() => void action.restore(user)}>
              放回输入框
            </Button>
          </div>
        </div>
      );
    }
    case "report": return <Report item={item} context={context} />;
    case "tail": return <TurnTail turnId={item.turnId} messages={item.turn.messages} sessionId={context.sessionId} workspaceRoot={context.workspaceRoot} />;
    case "traffic": return traffic(item);
    case "card":
      return item.event.type === "keep"
        ? <KeepCard agentId={item.event.agentId} eventKey={item.key} spaceId={spaceId} />
        : <ProposalCard proposal={item.event.proposal} eventKey={item.key} spaceId={spaceId} />;
    case "task": return <TaskCard task={item.event.task} eventKey={item.key} mailKey={item.mailKey} spaceId={spaceId} />;
    case "dispatches": return <DispatchGroup groupKey={item.key} items={item.items} spaceId={spaceId} detailed={mode === "detailed"} />;
    case "joins": return <JoinLine lineKey={item.key} items={item.items} spaceId={spaceId} />;
    // 收起行里的条目不再合组，这两种只出现在视图层。
    case "dispatch": return <DispatchGroup groupKey={`dispatches:${item.key}`} items={[item]} spaceId={spaceId} detailed={mode === "detailed"} />;
    case "join": return <JoinLine lineKey={item.key} items={[item]} spaceId={spaceId} />;
    case "process-group":
    case "worked": return <Group item={item} context={context} />;
    case "fold":
      return (
        <FoldLine
          foldKey={item.key}
          items={item.items}
          summary={item.summary}
          spaceId={spaceId}
          unsent={item.unsent.length > 0 ? <div className="flex flex-col gap-2">{item.unsent.map(traffic)}</div> : null}
        >
          {() => <div className="flex flex-col gap-2"><StreamItems items={item.items} context={context} /></div>}
        </FoldLine>
      );
  }
}

const isMessageItem = (item: Item): item is MessageItem => item.kind === "process" || item.kind === "block";

/** 同一块是不是装着同样的内容：分组对象每次都是新的，逐项比引用。 */
function sameItem(a: Item, b: Item): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  if (a.kind === "fold" && b.kind === "fold" && (a.unsent.length !== b.unsent.length || a.unsent.some((row, index) => row !== b.unsent[index]))) return false;
  if ("items" in a && "items" in b) return a.items.length === b.items.length && a.items.every((child, index) => sameItem(child as Item, b.items[index] as Item));
  if (a.kind === "traffic" && b.kind === "traffic") return a.event === b.event;
  if (a.kind === "divider") return a.at === b.at;
  return false;
}

const StreamEntry = memo(function StreamEntry({ item, context }: { item: Exclude<Item, MessageItem>; context: StreamContext }) {
  return (
    <ErrorBoundary area="space-stream" resetKey={item} fallback={({ error, retry }) => <RenderFailure message="这条消息显示出错了" error={error} onRetry={retry} />}>
      {renderItem(item, context)}
    </ErrorBoundary>
  );
}, (previous, next) => previous.context === next.context && sameItem(previous.item, next.item));

const Run = memo(MessageRun, (previous, next) => previous.context.openers === next.context.openers
  && previous.context.liveTail === next.context.liveTail
  && previous.items.length === next.items.length && previous.items.every((item, index) => item === next.items[index]));

export function StreamItems({ items, context, trimKey }: { items: readonly Item[]; context: StreamContext; trimKey?: string }) {
  const nodes: ReactNode[] = [];
  for (let index = 0; index < items.length;) {
    const item = items[index] as Item;
    // 连续过程行共用一个容器。边界在容器中间时本次不回收，以免重挂整组。
    if (trimKey !== undefined && item.key === trimKey) nodes.push(<span key="trim-marker" data-space-trim={trimKey} hidden />);
    if (!isMessageItem(item)) {
      nodes.push(<StreamEntry key={item.key} item={item} context={context} />);
      index += 1;
      continue;
    }
    const run: MessageItem[] = [];
    while (index < items.length && isMessageItem(items[index] as Item)) run.push(items[index++] as MessageItem);
    nodes.push(<Run key={item.key} items={run} context={context} />);
  }
  return <PlainBashRowContext.Provider value={true}>{nodes}</PlainBashRowContext.Provider>;
}
