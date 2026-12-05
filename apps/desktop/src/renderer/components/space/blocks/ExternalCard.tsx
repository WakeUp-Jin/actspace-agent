import { memo } from "react";
import type { SpaceMessageIndexEntry, SubscriptionView } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { describeNoReply, subscriptionForSource } from "../model/space-selectors";
import { useSpaceNav } from "../nav/space-nav-context";
import { viewActions } from "../model/view-store";
import { useSourceDefinitions } from "../settings/source-meta";
import { SourceIcon } from "../panel/SourceIcon";
import { clockText } from "./clock-text";
import { CARD_CLASS, EventShell, LINK_CLASS } from "./event-shell";
import { ReplyRow, type ReplyStatus } from "./ReplyRow";
import { useEventHighlight } from "./use-event-highlight";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

export { ReplyRow } from "./ReplyRow";

type ExternalView = {
  readonly subscription: SubscriptionView | null;
  readonly subscriptionsReady: boolean;
  readonly status: ReplyStatus;
  readonly error: string | undefined;
};

const STAGE_STATUS = { "reply-pending": "sending", "reply-failed": "failed", replied: "sent" } as const;

function useExternalView(spaceId: string, source: string, eventId: string | undefined, subscriptionId: string | undefined): ExternalView {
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

/** 外部事件卡：来源图标、「外部 · 来源 · 发送人」、时间；正文；订阅小字；底部回复状态。 */
export const ExternalCard = memo(function ExternalCard({ entry, reply, eventKey, spaceId, onRetry }: {
  entry: SpaceMessageIndexEntry;
  reply: SpaceMessageIndexEntry | null;
  eventKey: string;
  spaceId: string;
  /** 重发失败的回复；不给就不出「重试」。 */
  onRetry?: (eventId: string) => void;
}) {
  const lit = useEventHighlight(spaceId, eventKey);
  const source = entry.from.kind === "external" ? entry.from.source : "";
  const sender = entry.from.kind === "external" ? entry.from.name ?? entry.from.source : "";
  const view = useExternalView(spaceId, source, entry.eventId, entry.subscriptionId);
  const definitions = useSourceDefinitions();
  const { openChannelSettings } = useSpaceNav();
  const definition = definitions.status === "ready" ? definitions.sources.find((item) => item.kind === source) : undefined;
  const sourceName = definition?.displayName ?? source;
  const { subscription } = view;
  // 渠道的托管订阅在 Space 里改不了：点名字去全局设置里那个渠道的编辑页（V1-07 第 7.4 节）。
  const openSubscription = subscription?.managedBy
    ? () => openChannelSettings({ channelId: subscription.managedBy as string, spaceId })
    : subscription ? () => viewActions.openSettings("subscriptions", { kind: "subscription", id: subscription.id }) : undefined;
  const retry = onRetry && entry.eventId ? () => onRetry(entry.eventId as string) : undefined;
  const previewMuted = !entry.preview.trim() || entry.preview === "（早期记录，没有保存内容预览）";
  return (
    <EventShell eventKey={eventKey} lit={lit} label="外部事件" className={`${CARD_CLASS} overflow-hidden`}>
      <div className="flex flex-col gap-1 px-3 pb-2 pt-2.5">
        <header className="flex items-center gap-1.5 text-act-xs text-text-muted">
          <SourceIcon source={source} size={18} />
          <span className="min-w-0 truncate font-medium">外部 · {sourceName} · {sender}</span>
          <span className="ml-auto shrink-0 text-act-xxs tabular-nums text-text-faint">{clockText(entry.at)}</span>
        </header>
        <p className={`line-clamp-2 text-act-sm leading-relaxed [overflow-wrap:anywhere] ${previewMuted ? "text-text-faint" : "text-text-main"}`}>
          {entry.preview.trim() ? entry.preview : "（空内容）"}
        </p>
        <small className="text-act-xxs text-text-faint">
          订阅：
          {subscription ? (
            <PlainButton
              className={`${LINK_CLASS} text-act-xxs`}
              title={subscription.managedBy ? "在设置里打开这个渠道" : "在设置里打开这条订阅"}
              onClick={openSubscription}
            >
              {subscription.name}
            </PlainButton>
          ) : (
            <span data-subscription-missing>{view.subscriptionsReady ? (entry.subscriptionId !== undefined ? "已删除的订阅" : "无法确定的订阅") : "…"}</span>
          )}
          {" · 来自外面，不是你的指令"}
        </small>
      </div>
      <ReplyRow
        text={reply ? reply.preview : null}
        status={view.status}
        error={view.error}
        emptyText={describeNoReply(subscription, definition?.supportsReply, sourceName)}
        onRetry={retry}
      />
    </EventShell>
  );
});

/** 独立的对外回复事件（对应的外部卡不在窗口里）：只有回复行。 */
export const ReplyEventRow = memo(function ReplyEventRow({ entry, eventKey, spaceId, onRetry }: {
  entry: SpaceMessageIndexEntry;
  eventKey: string;
  spaceId: string;
  onRetry?: (eventId: string) => void;
}) {
  const lit = useEventHighlight(spaceId, eventKey);
  const source = entry.to[0]?.kind === "external" ? entry.to[0].source : "";
  const view = useExternalView(spaceId, source, entry.eventId, entry.subscriptionId);
  const retry = onRetry && entry.eventId ? () => onRetry(entry.eventId as string) : undefined;
  return (
    <EventShell eventKey={eventKey} lit={lit} label="对外回复" className={`${CARD_CLASS} overflow-hidden [&>div]:border-t-0`}>
      <ReplyRow text={entry.preview} status={view.status} error={view.error} onRetry={retry} />
    </EventShell>
  );
});
