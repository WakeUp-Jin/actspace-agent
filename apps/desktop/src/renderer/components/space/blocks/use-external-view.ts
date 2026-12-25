import type { SubscriptionView } from "@actspace/shared";
import { subscriptionForSource } from "../model/space-selectors";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

export type ReplyStatus = "sending" | "sent" | "failed";

export type ExternalView = {
  readonly subscription: SubscriptionView | null;
  readonly subscriptionsReady: boolean;
  readonly status: ReplyStatus;
  readonly error: string | undefined;
};

const STAGE_STATUS = { "reply-pending": "sending", "reply-failed": "failed", replied: "sent" } as const;

/** 一条外部消息（或它的回复）对应的订阅和回复状态；订阅表或回复阶段变了才重画。 */
export function useExternalView(spaceId: string, source: string, eventId: string | undefined, subscriptionId: string | undefined): ExternalView {
  return useSpaceSlice<ExternalView>(spaceId, (model) => {
    const ready = model.subscriptions.status === "ready";
    const stage = eventId ? model.replyStages.get(eventId) : undefined;
    return {
      subscription: ready ? subscriptionForSource(model.subscriptions.value, source, subscriptionId) : null,
      subscriptionsReady: ready,
      status: stage ? STAGE_STATUS[stage.stage] : "sent",
      error: stage?.error,
    };
  }, jsonEqual);
}
