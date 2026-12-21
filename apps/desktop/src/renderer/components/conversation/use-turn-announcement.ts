import { useEffect, useRef } from "react";
import { useAnnounce } from "../ui/LiveAnnouncer";
import { turnEndAnnouncement } from "./turn-announcement";
import type { ConversationTurn } from "./turns";

/**
 * 一轮跑完时给读屏软件念一句结果（最终回复、失败原因、已停止）。流式过程中不念：内容一直在变，逐段念会不停打断。
 * 只在同一个会话从运行转到空闲的那一刻念一次；刚挂载、切换会话、打开已经结束的会话都不念。
 */
export function useTurnEndAnnouncement(sessionId: string | null | undefined, isStreaming: boolean, turns: readonly ConversationTurn[]): void {
  const announce = useAnnounce();
  const latestTurns = useRef(turns);
  latestTurns.current = turns;
  // 正在跑的那一轮：结束的那一刻列表末尾可能已经是排队发出的下一条提问，不能直接取最后一轮。
  const runningTurnId = useRef<string | null>(null);
  if (isStreaming) runningTurnId.current = turns.at(-1)?.id ?? null;
  const previous = useRef({ sessionId, isStreaming });
  useEffect(() => {
    const before = previous.current;
    previous.current = { sessionId, isStreaming };
    if (before.sessionId !== sessionId || !before.isStreaming || isStreaming) return;
    const current = latestTurns.current;
    const text = turnEndAnnouncement(current.findLast((turn) => turn.id === runningTurnId.current) ?? current.at(-1));
    if (text) announce(text);
  }, [sessionId, isStreaming, announce]);
}
