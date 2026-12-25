import { useCallback, useRef } from "react";
import { retrySubscriptionReply } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";

/** 「重发」：重发失败的对外回复。进行中的不重复发；被拒绝（已发出等）时把原因用 toast 告诉用户，状态由订阅推送更新。 */
export function useRetryReply(spaceId: string): (eventId: string) => void {
  const inFlight = useRef(new Set<string>());
  return useCallback((eventId: string) => {
    if (inFlight.current.has(eventId)) return;
    inFlight.current.add(eventId);
    retrySubscriptionReply(spaceId, eventId)
      .catch((failure: unknown) => notifySpace(describeFailure(failure, "没能重发，请稍后再试。")))
      .finally(() => { inFlight.current.delete(eventId); });
  }, [spaceId]);
}
