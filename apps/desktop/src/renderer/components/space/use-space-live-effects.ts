import { useCallback, useEffect } from "react";
import { markSpaceViewed } from "../../api/spaces";
import { tabInfo, type TabKey } from "./model/space-selectors";
import type { SpaceLiveEvent } from "./model/space-store";
import { useSpaceLive, useSpaceModel } from "./model/space-store-registry";
import { viewActions, viewStore } from "./model/view-store";
import { flightEnds, joinFlightEnds, playStarFlight } from "./tabs/star-flight";

// 标签是刚被 ensureTabOpen 加出来的：等它渲染出来再飞。
const FLIGHT_DELAY_MS = 40;

function visible(spaceId: string): boolean {
  const state = viewStore.getState();
  return state.spaceId === spaceId && state.screen === "chat";
}

/**
 * Space 对话页的实时副作用（规范第 6、10、18 节）：
 * 给成员的信或它被拉进来时自动开标签（开在最后）；星点只在顶部 Agent 标签之间飞；看板有新变化亮蓝点；
 * 当前标签的成员状态是「有结果」时通知后端已看过（「等你决定」「出错」不因打开而清掉）。
 */
export function useSpaceLiveEffects(spaceId: string, activeTab: TabKey): void {
  const onLive = useCallback((event: SpaceLiveEvent) => {
    if (event.type === "board") {
      viewActions.markBoardChanged(spaceId);
      return;
    }
    if (event.type === "member-joined") {
      viewActions.ensureTabOpen(spaceId, event.member.agentId);
      if (visible(spaceId)) {
        const ends = joinFlightEnds(event.member.agentId);
        window.setTimeout(() => playStarFlight(ends.from, ends.to), FLIGHT_DELAY_MS);
      }
      return;
    }
    if (event.type !== "message") return;
    const entry = event.entry;
    if (entry.kind === "agent") {
      for (const target of entry.to) if (target.kind === "agent") viewActions.ensureTabOpen(spaceId, target.agentId);
    }
    const ends = flightEnds(entry);
    if (ends && visible(spaceId)) window.setTimeout(() => playStarFlight(ends.from, ends.to), FLIGHT_DELAY_MS);
  }, [spaceId]);
  useSpaceLive(spaceId, onLive);

  const detail = useSpaceModel(spaceId).detail;
  const info = detail ? tabInfo(detail, activeTab) : null;
  // 本机成员按本机会话编号，远程成员没有本机会话，按绑定的 memberId（不拿执行方的会话地址当已读标识）。
  const viewId = info?.member?.location === "server" ? info.member.binding?.memberId ?? null : info?.sessionId ?? null;
  const hasResult = info?.status === "has-result";
  useEffect(() => {
    if (!viewId || !hasResult) return;
    void markSpaceViewed(spaceId, viewId).catch(() => {});
  }, [spaceId, viewId, hasResult]);
}

