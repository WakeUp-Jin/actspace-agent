import { useCallback, useEffect, useState, useRef, type RefObject } from "react";
import { cx } from "../ui/Button";
import { getLatestTodoMessage, pickActiveTurnId, userMessageSummary, type ConversationTurn } from "./turns";

// 提问卡片跟着内容滚走；滚出视野后在消息区顶部叠一条一行高的同款卡片（参考 Cursor）。
// 叠加层不占布局，出现、消失都不会推动下面的消息。点它滚回这一轮（可编辑时直接进入编辑）。
const PINNED_LAYER_CLASS = "pointer-events-none absolute inset-x-0 top-0 z-12";
const PINNED_WRAP_CLASS =
  "pointer-events-auto mx-auto bg-[image:var(--act-gradient-surface-fade)] pb-3 pt-2 animate-[fade-in_140ms_ease-out_backwards]";
const PINNED_CARD_CLASS = "overflow-hidden rounded-act-lg border border-line bg-surface shadow-act-popover hover:border-line-strong";
// 整行是一个按钮，左侧文字截断、右侧进度，ui/Button 的固定内边距和居中排版放不下这种布局。
const PINNED_ROW_CLASS =
  "flex w-full min-w-0 cursor-text items-center gap-2.5 py-2 pl-[var(--conversation-card-padding)] pr-3 text-left transition-[border-color] duration-(--motion-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring/30";
const PINNED_TEXT_CLASS = "min-w-0 flex-1 truncate text-act-base leading-5.5 text-text-main";
const PINNED_PROGRESS_CLASS =
  "inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-surface-subtle px-2 text-act-xs tabular-nums text-text-muted";
// 提问卡片底边离开视野这么多像素后才叠精简条；这一轮剩下不到这么高时不再叠，避免盖住下一轮的提问。
const PINNED_REVEAL_OFFSET_PX = 8;
const PINNED_TURN_TAIL_PX = 72;

function oneLine(text: string): string {
  return text.replace(/\s*\n+\s*/g, " ").trim();
}

/**
 * 消息区顶部的一行提问条：提问摘要 + 任务进度（agent-edit-resend-rewind.md §5.3）。
 * 放在滚动容器的定位父元素里，`className` 给出和消息栈相同的宽度。
 */
export function PinnedTurnPrompt({
  scrollRef,
  getTurnElement,
  turns,
  mountedFrom = 0,
  className,
  onJump,
}: {
  getTurnElement: (id: string) => HTMLElement | undefined;
  /** 滚动容器。要和本组件一起挂载、卸载：滚动监听只在挂载和轮次列表的首尾、条数变化时挂。 */
  scrollRef: RefObject<HTMLElement | null>;
  turns: readonly ConversationTurn[];
  /** `turns` 里从这一轮起才挂载了（会话区只挂载末尾一段），找提问时不看它前面的。 */
  mountedFrom?: number;
  className: string;
  /** 回到这条提问（会话页同时进入编辑）；不给时直接滚到这一轮顶部。 */
  onJump?: (turnId: string) => void;
}) {
  const cursor = useRef(0);
  const [pinned, setPinned] = useState<{ id: string; index: number } | null>(null);
  // `update` 经 ref 读最新的轮次：流式时每来一批文字 `turns` 都是新数组，滚动监听不跟着重挂。
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const mountedFromRef = useRef(mountedFrom);
  mountedFromRef.current = mountedFrom;

  const update = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const turns = turnsRef.current;
    const top = scroller.getBoundingClientRect().top;
    const id = pickActiveTurnId(turns, (key) => getTurnElement(key)?.getBoundingClientRect().top, top + 1, cursor, mountedFromRef.current);
    const turn = id ? getTurnElement(id) : undefined;
    const card = turn?.querySelector(".turn-prompt-card");
    const visible = turn && card && card.getBoundingClientRect().bottom <= top + PINNED_REVEAL_OFFSET_PX
      && turn.getBoundingClientRect().bottom >= top + PINNED_TURN_TAIL_PX;
    const index = cursor.current;
    if (!visible || !id) setPinned(null);
    else setPinned((prev) => prev?.id === id && prev.index === index ? prev : { id, index });
  }, [scrollRef, getTurnElement]);

  // 轮次列表的首尾或条数变了（换会话、前插历史、新的一轮）、挂载的范围变了，才重新挂监听、重新量一次。
  // 只有最后一轮的内容在变时，位置由滚动事件带动，不用每批文字都量。
  const firstTurnId = turns[0]?.id;
  const lastTurnId = turns[turns.length - 1]?.id;
  const turnCount = turns.length;
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    scroller.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      scroller.removeEventListener("scroll", schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [scrollRef, update, firstTurnId, lastTurnId, turnCount, mountedFrom]);

  // 前插历史后旧下标可能已指向另一轮，重新测量前不能显示或跳转到错误的提问。
  const turn = pinned && turns[pinned.index]?.id === pinned.id ? turns[pinned.index] : undefined;
  const user = turn?.user;
  if (!turn || !user) return null;

  const text = userMessageSummary(user);
  const todo = getLatestTodoMessage(turn.messages);
  const showTodo = Boolean(todo && (todo.totalCount > 0 || todo.status === "failed"));
  const jump = () => {
    setPinned(null);
    if (onJump) {
      onJump(turn.id);
      return;
    }
    getTurnElement(turn.id)?.scrollIntoView({ block: "start" });
  };

  return (
    <div className={PINNED_LAYER_CLASS}>
      <div className={cx(PINNED_WRAP_CLASS, className)}>
        <div className={PINNED_CARD_CLASS} data-testid="pinned-turn-prompt">
          <button
            type="button"
            className={PINNED_ROW_CLASS}
            aria-label={`回到提问：${oneLine(text)}`}
            onClick={jump}
          >
            <span className={PINNED_TEXT_CLASS}>{oneLine(text)}</span>
            {showTodo && todo ? (
              <span className={PINNED_PROGRESS_CLASS} aria-label={`任务 ${todo.completedCount}/${todo.totalCount}`}>
                <span
                  className="size-3 rounded-full"
                  style={{ background: `conic-gradient(var(--color-success) ${todo.totalCount ? (todo.completedCount / todo.totalCount) * 100 : 0}%, var(--color-border) 0)` }}
                  aria-hidden="true"
                />
                {todo.completedCount}/{todo.totalCount}
              </span>
            ) : null}
          </button>
        </div>
      </div>
    </div>
  );
}
