import { memo, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import type { ComposerAttachment, MessageBlock } from "@actspace/shared";
import { ResponseAnnotationPill } from "../composer/ResponseAnnotationPill";
import { ErrorBoundary, RenderFailure } from "../ui/ErrorBoundary";
import { BackgroundNoticeRow } from "../messages/BackgroundNoticeRow";
import { SubagentMessageCard } from "../messages/SubagentMessageCard";
import { TodoListBlock } from "../messages/TodoListBlock";
import { HeadingOffsetContext } from "../messages/markdown/contexts";
import { ReplyStreamingContext, WritingReplyContext } from "../messages/reply-streaming-context";
import { ToolActivityGroup } from "../messages/ToolActivityGroup";
import { USER_ANNOTATIONS_ONLY_ROW_CLASS, USER_ANNOTATIONS_ROW_CLASS, UserMessage } from "../messages/UserMessage";
import { listedMessages, renderMessageList, type SubagentOpenHandler, type ReadMessageBlock } from "./render-message";
import { TurnTail } from "../turn-tail/TurnTail";
import { settleEntryAnimations, skipEntryAnimations } from "./entry-animation";
import { TurnActions } from "./TurnActions";
import { finalAssistantMessages, getLatestTodoMessage, hasToolLikeItem, liftSubagentMessages, settledPrefixLength, splitTurnMessages, userMessageHasBody, workDurationMs, type ConversationTurn } from "./turns";
import { TurnPromptEditor } from "./TurnPromptEditor";
import { useTurnEdit } from "./turn-edit-context";
import { cn } from "../ui/cn";

const MESSAGE_TURN_CLASS = "message-turn relative flex min-w-0 flex-col gap-0";
// 提问卡片不吸顶，跟着内容滚走；滚出视野后由 PinnedTurnPrompt 在顶部叠一行。
const TURN_PROMPT_CLASS = "turn-prompt min-w-0 py-4";
// 来信唤醒的一轮以来信卡片开头，占提问卡片的位置。
const TURN_LETTER_CLASS = "turn-prompt min-w-0 pt-4 pb-2";
const TURN_PROMPT_ANCHOR_CLASS = "turn-prompt-card";
const TURN_PROMPT_CARD_CLASS =
  `${TURN_PROMPT_ANCHOR_CLASS} overflow-hidden rounded-act-lg border border-line bg-surface`;
// 可编辑的提问卡片：悬停边框加深、文本光标，点击原地变成编辑器（agent-edit-resend-rewind.md §5.1）。
const TURN_PROMPT_CARD_EDITABLE_CLASS = "cursor-text transition-[border-color] duration-(--motion-fast) hover:border-line-strong";
// 编辑时，编辑器以下（这一轮的正文、轮尾和之后所有轮次）变淡、不响应鼠标；发送时淡出。
const TURN_DIM_CLASS = "transition-[opacity,filter] duration-(--motion-slow) ease-out";
const TURN_DIMMED_CLASS = "pointer-events-none opacity-30 saturate-[.4]";
const TURN_LEAVING_CLASS = "pointer-events-none opacity-0";

/** 编辑时这一轮哪些部分变淡：`body` 是编辑器所在轮（提问之外），`all` 是之后的轮次。 */
export type TurnDim = "body" | "all";
const TURN_BODY_CLASS = "turn-body message-flow flex min-w-0 flex-col";
const ASSISTANT_TURN_GROUP_CLASS = "group/assistant-turn min-w-0";
// 出错占位和提问、回复的文字共用同一条左边缘。
const TURN_FAILURE_CLASS = "px-[var(--conversation-text-inset)]";
// 读屏用的标题：看不见，拖选复制时也不带进剪贴板。
const TURN_HEADING_CLASS = "sr-only select-none";
// 提问是二级标题、回复是三级，回复正文里的标题（Markdown 的 `#`、`##`…）接着往下排，从四级起。
const TURN_CONTENT_HEADING_OFFSET = 3;

/**
 * 每轮给读屏软件两个标题：提问（h2）和它下面的回复（h3），按标题键就能在轮次之间跳。
 * 编号可靠时带上「第 N 轮」，和轮次导航的叫法一致；后台通知、来信唤醒的一轮没有提问，用开头那一行的叫法。
 */
function promptHeading(turn: ConversationTurn, turnNumber: number | undefined): string | null {
  if (turn.user) return turnNumber ? `第 ${turnNumber} 轮的提问` : "提问";
  if (!turn.notice) return null;
  return turn.notice.taskKind === "agent_message" ? "来信" : "通知";
}

/** 压缩、工作树准备各自成一轮，只有一条分隔行，不是回复。 */
function replyHeading(turn: ConversationTurn, turnNumber: number | undefined): string | null {
  if (turn.messages.length === 0) return null;
  if (turn.messages.every((message) => message.kind === "context_compaction" || message.kind === "workspace_preparation")) return null;
  return turnNumber ? `第 ${turnNumber} 轮的回复` : "回复";
}

function renderProcessContent(
  processItems: MessageBlock[],
  isActive: boolean,
  finalReply: MessageBlock[],
  onOpenSubagent?: SubagentOpenHandler,
  replyCompleted = false,
  onOpenReadFile?: (message: ReadMessageBlock) => void,
  onOpenWorkspaceFile?: (path: string, line?: number) => void,
  completeTurn = true,
): ReactNode[] {
  return [
    <ToolActivityGroup
      key="work"
      running={isActive}
      durationMs={completeTurn ? workDurationMs(processItems, finalReply) : undefined}
      settledRows={isActive ? settledPrefixLength(listedMessages(processItems)) : 0}
    >
      {renderMessageList(processItems, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile)}
    </ToolActivityGroup>,
  ];
}

function dimClass(dim: TurnDim | undefined, leaving: boolean): string {
  if (!dim) return "";
  return `${TURN_DIM_CLASS} ${leaving ? TURN_LEAVING_CLASS : TURN_DIMMED_CLASS}`;
}

export function TurnPrompt({
  turn,
  editable,
  onOpenAttachmentPreview,
  sessionId,
  onOpenSubagent,
}: {
  turn: ConversationTurn;
  editable: boolean;
  onOpenAttachmentPreview?: (attachment: ComposerAttachment) => void;
  sessionId?: string | null;
  onOpenSubagent?: SubagentOpenHandler;
}) {
  const edit = useTurnEdit();
  if (!turn.user) {
    if (!turn.notice) return null;
    if (turn.notice.taskKind === "agent_message") return <div className={TURN_LETTER_CLASS}><SubagentMessageCard message={turn.notice} onOpenSubagent={onOpenSubagent} /></div>;
    return <BackgroundNoticeRow message={turn.notice} onOpenSubagent={onOpenSubagent} />;
  }
  const latestTodo = getLatestTodoMessage(turn.messages);
  const editing = edit?.editing?.turnId === turn.id ? edit.editing : null;
  if (edit && editing) {
    return (
      <div className={TURN_PROMPT_CLASS}>
        <TurnPromptEditor key={editing.key} sessionId={edit.sessionId} initial={editing.draft} onCancel={edit.cancel} onSubmit={edit.submit} />
      </div>
    );
  }
  const canEdit = editable && edit !== null;
  // 拖选文字、点附件预览时不进入编辑。
  const startEdit = (event: MouseEvent<HTMLDivElement>) => {
    if (!canEdit || window.getSelection()?.toString()) return;
    if (event.target instanceof Element && event.target.closest("button, a")) return;
    edit.start(turn.id);
  };

  const showTodo = Boolean(latestTodo && (latestTodo.totalCount > 0 || latestTodo.status === "failed"));
  // 只发回复批注（没有文字、附件和待办）时不画空卡片，只留批注胶囊；这样的提问也就没有可点的编辑入口。
  const showCard = userMessageHasBody(turn.user) || showTodo;

  return (
    <div className={TURN_PROMPT_CLASS}>
      {turn.user.responseAnnotations?.length ? (
        // 没有卡片时批注行顶替卡片的锚点：PinnedTurnPrompt 按 `.turn-prompt-card` 判断提问是否滚出视野。
        <div className={showCard ? USER_ANNOTATIONS_ROW_CLASS : `${TURN_PROMPT_ANCHOR_CLASS} ${USER_ANNOTATIONS_ONLY_ROW_CLASS}`}>
          <ResponseAnnotationPill annotations={turn.user.responseAnnotations} variant="sent" />
        </div>
      ) : null}
      {showCard ? (
        <div
          className={canEdit ? `${TURN_PROMPT_CARD_CLASS} ${TURN_PROMPT_CARD_EDITABLE_CLASS}` : TURN_PROMPT_CARD_CLASS}
          data-editable={canEdit ? "true" : undefined}
          title={canEdit ? "点击编辑并重新发送" : undefined}
          onClick={canEdit ? startEdit : undefined}
        >
          <UserMessage
            message={turn.user}
            onOpenAttachmentPreview={onOpenAttachmentPreview}
            sessionId={sessionId}
            variant="execution"
          />
          {showTodo && latestTodo ? <TodoListBlock message={latestTodo} attached /> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 渲染一个 turn 的正文：含工具时把过程聚合进 ToolActivityGroup（执行中平铺 / 完成后 Worked for 折叠），
 * 最终回复始终留在折叠组外正常渲染；没有工具时回退到原来的平铺渲染。
 */
function renderTurnBody(
  turn: ConversationTurn,
  isActive: boolean,
  onOpenSubagent?: SubagentOpenHandler,
  onOpenReadFile?: (message: ReadMessageBlock) => void,
  onOpenWorkspaceFile?: (path: string, line?: number) => void,
) {
  const { workItems, finalReply, failures } = splitTurnMessages(turn.messages);
  const replyCompleted = !isActive && finalReply.length > 0;
  const attachTodoToPrompt = Boolean(turn.user);
  const preparationItems = workItems.filter((message) => message.kind === "workspace_preparation");
  const latestTodo = attachTodoToPrompt ? getLatestTodoMessage(workItems) : undefined;
  const { process: processItems, letters } = liftSubagentMessages(workItems.filter(
    (message) => message.kind !== "workspace_preparation" && (!attachTodoToPrompt || message.kind !== "todo"),
  ), isActive);
  const processContent = processItems.length === 0
    ? null
    : hasToolLikeItem(processItems)
      ? renderProcessContent(processItems, isActive, finalReply, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile, Boolean(turn.user))
      : renderMessageList(processItems, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile);

  if (!hasToolLikeItem(processItems) && !latestTodo) {
    return renderMessageList(turn.messages, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile);
  }

  return (
    <>
      {preparationItems.length > 0 ? renderMessageList(preparationItems, onOpenSubagent, false, onOpenReadFile, onOpenWorkspaceFile) : null}
      {processContent}
      {letters.length > 0 ? renderMessageList(letters, onOpenSubagent, false, onOpenReadFile, onOpenWorkspaceFile) : null}
      {finalReply.length > 0 ? <div className={cn("message-flow", processContent && "message-flow-final")}>{renderMessageList(finalReply, onOpenSubagent, false, onOpenReadFile, onOpenWorkspaceFile)}</div> : null}
      {failures.length > 0 ? renderMessageList(failures, onOpenSubagent, false, onOpenReadFile, onOpenWorkspaceFile) : null}
    </>
  );
}

/** 正在写的回复：这一轮还在跑，且最后一项是回复。回复后面已经接了工具、思考或等待行，说明它写完了。 */
function writingReplyId(turn: ConversationTurn, isActive: boolean): string | null {
  if (!isActive) return null;
  const last = turn.messages.at(-1);
  return last?.kind === "assistant" ? last.id : null;
}

type TurnViewProps = {
  turn: ConversationTurn;
  /** 正在流式输出的最后一轮。 */
  isActive: boolean;
  /** 会话里的最后一轮：它的回复操作一直显示，更早的轮次悬停才出现。 */
  isLatest?: boolean;
  sessionId: string | null;
  workspaceRoot?: string | null;
  /** 从 1 开始的用户轮次；更早的历史还没加载时为空（编号不可靠）。 */
  turnNumber?: number;
  /** 有用户输入的轮次登记到轮次导航；没有用户输入的（压缩、工作树准备）不登记。 */
  setTurnElement: (turnId: string, element: HTMLElement | null) => void;
  onOpenAttachmentPreview?: (attachment: ComposerAttachment) => void;
  onOpenSubagent?: SubagentOpenHandler;
  onOpenReadFile?: (message: ReadMessageBlock) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
  /** 提问卡片可以点开编辑（会话空闲、不是继承来的轮次）。 */
  editable?: boolean;
  /** 工程师轨迹使用内部运行目录，不能用来建立用户会话。 */
  allowFork?: boolean;
  /** 有提问正在编辑时，这一轮变淡的部分。 */
  dim?: TurnDim;
  /** 编辑后发送：变淡的部分淡出。 */
  leaving?: boolean;
  /** 这一轮是后来挂回来的历史（见 `mounted-turns.ts`）：挂载时不播入场动画。 */
  revealed?: boolean;
};

/** 提问以下的部分：过程和最终回复、轮尾（改动卡、交付卡、图片）、回复操作。单独成组件，渲染时抛的错才落在 TurnView 里包它的那一层。 */
function TurnReply({
  turn,
  isActive,
  isLatest,
  sessionId,
  workspaceRoot,
  turnNumber,
  onOpenSubagent,
  onOpenReadFile,
  onOpenWorkspaceFile,
  allowFork,
}: Pick<TurnViewProps, "turn" | "isActive" | "sessionId" | "workspaceRoot" | "turnNumber" | "onOpenSubagent" | "onOpenReadFile" | "onOpenWorkspaceFile"> & { isLatest: boolean; allowFork: boolean }) {
  return (
    <>
      <ReplyStreamingContext.Provider value={isActive}>
        <WritingReplyContext.Provider value={writingReplyId(turn, isActive)}>
          <div className={TURN_BODY_CLASS}>
            {renderTurnBody(turn, isActive, onOpenSubagent, onOpenReadFile, onOpenWorkspaceFile)}
          </div>
        </WritingReplyContext.Provider>
      </ReplyStreamingContext.Provider>
      {splitTurnMessages(turn.messages).finalReply.length > 0 && !isActive ? (
        <TurnTail
          turnId={turn.id}
          turnNumber={turnNumber}
          messages={turn.messages}
          sessionId={sessionId}
          workspaceRoot={workspaceRoot}
        />
      ) : null}
      <TurnActions
        allowFork={allowFork}
        completeTurn={Boolean(turn.user)}
        revealAlways={isLatest && !isActive}
        turnActive={isActive}
        sessionId={sessionId}
        assistantMessages={finalAssistantMessages(turn)}
      />
    </>
  );
}

// 还在流式输出的一轮出错后不逐帧重试：每来一段都要把整轮的过程和回复重新渲染一遍。结束时 resetKey 换成内容，重试一次。
const STREAMING = Symbol("streaming");

/** 一轮对话：用户输入，和它下面的回复部分。两部分各包一层错误边界，一部分渲染抛错时另一部分、其他轮次和输入框照常。 */
export const TurnView = memo(function TurnView({
  turn,
  isActive,
  isLatest = false,
  sessionId,
  workspaceRoot,
  turnNumber,
  setTurnElement,
  onOpenAttachmentPreview,
  onOpenSubagent,
  onOpenReadFile,
  onOpenWorkspaceFile,
  editable = false,
  allowFork = true,
  dim,
  leaving = false,
  revealed = false,
}: TurnViewProps) {
  const promptDim = dim === "all" ? dimClass(dim, leaving) : "";
  // turn 每次投影都是新对象。内容没变就沿用上一个，出错的部分不会因为别的属性变了（会话转空闲、编辑时变淡）再渲染一遍。
  const content = useRef(turn);
  if (!isActive && !sameTurnContent(content.current, turn)) content.current = turn;
  const contentKey = isActive ? STREAMING : content.current;
  // 入场动画只在刚挂载时播：这一轮以后才被渲染出来（往上翻、跳过去）时，里面的消息不再淡入一遍。
  // 挂回来的历史轮一行也不播。只看挂载那一刻：之后 `revealed` 变了不用再处理。
  const section = useRef<HTMLElement | null>(null);
  const mountedAsRevealed = useRef(revealed);
  useLayoutEffect(() => {
    if (!section.current) return;
    if (mountedAsRevealed.current) skipEntryAnimations(section.current);
    else settleEntryAnimations(section.current);
  }, []);
  const promptTitle = promptHeading(turn, turnNumber);
  const replyTitle = replyHeading(turn, turnNumber);
  return (
    <HeadingOffsetContext.Provider value={TURN_CONTENT_HEADING_OFFSET}>
      <section
        className={MESSAGE_TURN_CLASS}
        ref={(element) => {
          section.current = element;
          setTurnElement(turn.id, element);
        }}
        style={{ contentVisibility: "auto", containIntrinsicSize: "auto 240px" }}
        data-conversation-turn-id={turn.user ? turn.id : undefined}
      >
        <div className={promptDim || undefined}>
          {/* 标题放在提问卡片和 `.message-flow` 外面：那里按相邻关系加间距，批注按回复里的文字算偏移。 */}
          {promptTitle ? <h2 className={TURN_HEADING_CLASS}>{promptTitle}</h2> : null}
          <ErrorBoundary
            area="turn-prompt"
            resetKey={contentKey}
            fallback={({ error, retry }) => <RenderFailure className={cn(TURN_FAILURE_CLASS, "py-4")} message="这条消息显示出错了" error={error} onRetry={retry} />}
          >
            <TurnPrompt turn={turn} editable={editable} onOpenAttachmentPreview={onOpenAttachmentPreview} sessionId={sessionId} onOpenSubagent={onOpenSubagent} />
          </ErrorBoundary>
        </div>
        <div className={dim ? `${ASSISTANT_TURN_GROUP_CLASS} ${dimClass(dim, leaving)}` : ASSISTANT_TURN_GROUP_CLASS}>
          {replyTitle ? <h3 className={TURN_HEADING_CLASS}>{replyTitle}</h3> : null}
          <ErrorBoundary
            area="turn-reply"
            resetKey={contentKey}
            fallback={({ error, retry }) => <RenderFailure className={cn(TURN_FAILURE_CLASS, "py-2")} message="这一轮的回复显示出错了" error={error} onRetry={retry} />}
          >
            <TurnReply
              turn={turn}
              isActive={isActive}
              isLatest={isLatest}
              sessionId={sessionId}
              workspaceRoot={workspaceRoot}
              turnNumber={turnNumber}
              onOpenSubagent={onOpenSubagent}
              onOpenReadFile={onOpenReadFile}
              onOpenWorkspaceFile={onOpenWorkspaceFile}
              allowFork={allowFork}
            />
          </ErrorBoundary>
        </div>
      </section>
    </HeadingOffsetContext.Provider>
  );
}, sameTurnViewProps);

/** 两个 turn 对象装的是不是同一批内容：消息块逐个比引用。 */
function sameTurnContent(before: ConversationTurn, after: ConversationTurn): boolean {
  if (before === after) return true;
  return before.id === after.id
    && before.user === after.user
    && before.messages.length === after.messages.length
    && before.messages.every((message, index) => message === after.messages[index]);
}

/**
 * 每次投影都会重新分组出新的 turn 对象，但历史轮次里的消息块引用不变：
 * 按消息逐个比引用，流式时只有最后一轮重渲染。
 */
function sameTurnViewProps(previous: TurnViewProps, next: TurnViewProps): boolean {
  for (const key of Object.keys(next) as (keyof TurnViewProps)[]) {
    if (key !== "turn" && !Object.is(previous[key], next[key])) return false;
  }
  if (Object.keys(previous).length !== Object.keys(next).length) return false;
  return sameTurnContent(previous.turn, next.turn);
}
