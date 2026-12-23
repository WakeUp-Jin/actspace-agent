import { memo, useCallback, useState, type ReactNode } from "react";
import { BOARD_OPEN_TASK_STATUSES, type MemberStatus, type SpaceMessageIndexEntry, type SpaceResultOutcome } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { SourceIcon } from "../panel/SourceIcon";
import { useSourceDefinitions } from "../settings/source-meta";
import { COORD_TAB, OUTCOME_LABEL, OUTCOME_REASON, bubblePair, describeNoReply, externalSenderName, isOpaqueUserId, partyKey, type ResolvedParty, type TabKey } from "../model/space-selectors";
import { useSpaceNav } from "../nav/space-nav-context";
import { viewActions } from "../model/view-store";
import { ConversationBubble } from "./ConversationBubble";
import { clockText } from "./clock-text";
import { EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { ReplyRow } from "./ReplyRow";
import { ROW_HEAD_CLASS, ROW_LINK_CLASS, ROW_SHELL_CLASS, ROW_TIME_CLASS, RowBody, RowChevron, RowFoot, RowText } from "./stream-row";
import { useEventHighlight } from "./use-event-highlight";
import { useExternalView } from "./use-external-view";
import { useParties } from "./use-parties";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";
import { cn } from "../../ui/cn";

/** 结果通知的原因标签：卡住写原因；失败写「失败」（流水里只有正文预览，没有单独的失败原因）。 */
export function outcomeReason(outcome: SpaceResultOutcome): { text: string; danger: boolean } | null {
  if (outcome === "failed") return { text: "失败", danger: true };
  const text = OUTCOME_REASON[outcome];
  return text ? { text, danger: false } : null;
}

/** 结局名的颜色：做完一轮 `op`，失败 `danger`，卡住 `warning`，其余淡色。 */
export function outcomeToneClass(outcome: SpaceResultOutcome): string {
  switch (outcome) {
    case "done": return "text-operational";
    case "failed": return "text-danger";
    case "step-limit":
    case "approval-wait": return "text-warning";
    default: return "text-text-faint";
  }
}

/** 一行输入：头像、名字、一个词、正文一行（展开后不再重复）、时间、箭头；展开后下面平铺 `children`。 */
function InputShell({ eventKey, spaceId, label, avatar, name, verb, verbClass, preview, previewMuted, at, below, children }: {
  eventKey: string;
  spaceId: string;
  label: string;
  avatar: ReactNode;
  name: string;
  verb: string;
  verbClass: string;
  preview: string;
  previewMuted: boolean;
  at: string;
  /** 始终可见、排在展开内容之后的东西（外部消息的回复行：先读到原文，再读到回复）。 */
  below?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const expand = useCallback(() => setOpen(true), []);
  const lit = useEventHighlight(spaceId, eventKey, expand);
  return (
    <EventShell eventKey={eventKey} lit={lit} label={label} className={ROW_SHELL_CLASS}>
      <PlainButton className={ROW_HEAD_CLASS} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {avatar}
        <span className="max-w-[40%] shrink-0 truncate text-act-sm font-semibold text-text-main">{name}</span>
        <span className={cn("min-w-0 truncate text-act-xs", verbClass)} data-input-verb>{verb}</span>
        {open ? <span className="flex-1" /> : <span className={cn("min-w-0 flex-1 truncate text-act-sm", previewMuted ? "text-text-faint" : "text-text-muted")}>{preview}</span>}
        <span className={ROW_TIME_CLASS}>{clockText(at)}</span>
        <RowChevron open={open} />
      </PlainButton>
      {open ? <RowBody>{children}</RowBody> : null}
      {below}
    </EventShell>
  );
}

const partyName = (party: ResolvedParty | undefined): string => (party && "name" in party ? party.name : "你");

/** 来信：成员或协调 Agent 发给当前标签的信。`fullText` 是这封信被读到时的原文，没有就用流水里的预览。 */
export const MailInputRow = memo(function MailInputRow({ entry, eventKey, spaceId, tabKey, fullText }: {
  entry: SpaceMessageIndexEntry;
  eventKey: string;
  spaceId: string;
  tabKey: TabKey;
  fullText?: string | undefined;
}) {
  const [bubble, setBubble] = useState(false);
  const { parties, spaceAvatar } = useParties(spaceId, [entry.from, ...entry.to]);
  const [from] = parties;
  const pair = bubblePair(entry, tabKey);
  if (!from) return null;
  const body = fullText ?? entry.preview;
  return (
    <InputShell
      eventKey={eventKey}
      spaceId={spaceId}
      label="来信"
      avatar={<PartyAvatar party={from} size={18} spaceAvatar={spaceAvatar} />}
      name={partyName(from)}
      verb="来信"
      verbClass="text-text-faint"
      preview={entry.preview}
      previewMuted={false}
      at={entry.at}
    >
      <RowText>{body}</RowText>
      {pair ? (
        <RowFoot>
          <ConversationBubble spaceId={spaceId} a={pair[0]} b={pair[1]} open={bubble} onOpenChange={setBubble}>
            <PlainButton className={ROW_LINK_CLASS} onClick={() => setBubble(true)}>看和 {partyName(from)} 的往来</PlainButton>
          </ConversationBubble>
        </RowFoot>
      ) : null}
    </InputShell>
  );
});

type Who = { readonly key: TabKey | null; readonly name: string; readonly status: MemberStatus | null; readonly openTasks: readonly string[] };

/** 发这条结果通知的成员：名字、名下没做完的活。 */
function useWho(spaceId: string, entry: SpaceMessageIndexEntry): Who {
  const key = partyKey(entry.from);
  const fallback = entry.from.kind === "agent" ? entry.from.name ?? "已删除的 Agent" : "协调 Agent";
  return useSpaceSlice<Who>(spaceId, (model) => {
    const detail = model.detail;
    if (!key || !detail) return { key, name: fallback, status: null, openTasks: [] };
    const member = key === COORD_TAB ? null : detail.members.find((item) => item.agentId === key);
    const name = key === COORD_TAB ? "协调 Agent" : member?.name ?? fallback;
    const status = key === COORD_TAB ? detail.coordinator.status : member?.status ?? null;
    const tasks = model.board.status === "ready" ? model.board.value.tasks : [];
    const openTasks = tasks.filter((task) => task.assignee === key && BOARD_OPEN_TASK_STATUSES.includes(task.status)).map((task) => task.id);
    return { key, name, status, openTasks };
  }, jsonEqual);
}

/** 结果通知：成员这一轮的结局。展开看预览（成员最后回复的开头）、原因、没做完的活、「去它的标签」。 */
export const ResultInputRow = memo(function ResultInputRow({ entry, eventKey, spaceId }: { entry: SpaceMessageIndexEntry; eventKey: string; spaceId: string }) {
  const who = useWho(spaceId, entry);
  const { parties, spaceAvatar } = useParties(spaceId, [entry.from]);
  const [from] = parties;
  const outcome = entry.outcome ?? "done";
  const reason = outcomeReason(outcome);
  const body = entry.preview.trim();
  if (!from) return null;
  return (
    <InputShell
      eventKey={eventKey}
      spaceId={spaceId}
      label="结果通知"
      avatar={<PartyAvatar party={from} size={18} spaceAvatar={spaceAvatar} />}
      name={who.name}
      verb={OUTCOME_LABEL[outcome]}
      verbClass={outcomeToneClass(outcome)}
      preview={entry.preview}
      previewMuted={false}
      at={entry.at}
    >
      <RowText muted={!body}>{body || "（没有留下文字）"}</RowText>
      <RowFoot>
        {reason ? <span className={reason.danger ? "text-danger" : "text-warning"} data-outcome-reason>{reason.text}</span> : null}
        {who.openTasks.length > 0 ? (
          <span className="inline-flex flex-wrap items-center gap-x-1">
            名下还没做完的：
            {who.openTasks.map((id) => (
              <PlainButton key={id} className={cn(ROW_LINK_CLASS, "tabular-nums")} onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id })}>{id}</PlainButton>
            ))}
          </span>
        ) : null}
        {who.key ? <PlainButton className={ROW_LINK_CLASS} onClick={() => { if (who.key) viewActions.openTab(spaceId, who.key); }}>去它的标签</PlainButton> : null}
      </RowFoot>
    </InputShell>
  );
});

/** 外部消息：来源图标块、发送人、「来源 · 订阅 · 外面来的」；回复行始终在下面，不用展开。 */
export const ExternalInputRow = memo(function ExternalInputRow({ entry, reply, eventKey, spaceId, onRetry }: {
  entry: SpaceMessageIndexEntry;
  reply: SpaceMessageIndexEntry | null;
  eventKey: string;
  spaceId: string;
  /** 重发失败的回复；不给就不出「重试」。 */
  onRetry?: (eventId: string) => void;
}) {
  const source = entry.from.kind === "external" ? entry.from.source : "";
  const view = useExternalView(spaceId, source, entry.eventId, entry.subscriptionId);
  const definitions = useSourceDefinitions();
  const definition = definitions.status === "ready" ? definitions.sources.find((item) => item.kind === source) : undefined;
  const sourceName = definition?.displayName ?? source;
  const { subscription } = view;
  // 飞书的发送者名字就是渠道名；早期记录里存的是 open_id，换成渠道名（订阅名），拿不到再用来源名。
  const idAsName = entry.from.kind === "external" && isOpaqueUserId(entry.from.name);
  const sender = entry.from.kind === "external" ? externalSenderName(entry.from, () => (idAsName ? subscription?.name : undefined) ?? sourceName) : "";
  const { openChannelSettings } = useSpaceNav();
  // 渠道的托管订阅在 Space 里改不了：点名字去全局设置里那个渠道的编辑页（V1-07 第 7.4 节）。
  const openSubscription = subscription?.managedBy
    ? () => openChannelSettings({ channelId: subscription.managedBy as string, spaceId })
    : subscription ? () => viewActions.openSettings("subscriptions", { kind: "subscription", id: subscription.id }) : undefined;
  const retry = onRetry && entry.eventId ? () => onRetry(entry.eventId as string) : undefined;
  const empty = !entry.preview.trim();
  const earlyRecord = entry.preview === "（早期记录，没有保存内容预览）";
  const subscriptionName = subscription?.name ?? (view.subscriptionsReady ? (entry.subscriptionId !== undefined ? "已删除的订阅" : "无法确定的订阅") : "");
  const verb = [sender === sourceName ? "" : sourceName, subscriptionName === sender ? "" : subscriptionName, "外面来的"].filter(Boolean).join(" · ");
  return (
    <InputShell
      eventKey={eventKey}
      spaceId={spaceId}
      label="外部消息"
      avatar={<SourceIcon source={source} size={18} />}
      name={sender}
      verb={verb}
      verbClass="text-text-faint"
      preview={empty ? "（空内容）" : entry.preview}
      previewMuted={empty || earlyRecord}
      at={entry.at}
      below={(
        <ReplyRow
          variant="inline"
          text={reply ? reply.preview : null}
          status={view.status}
          error={view.error}
          emptyText={describeNoReply(subscription, definition?.supportsReply, sourceName)}
          onRetry={retry}
        />
      )}
    >
      <RowText muted={empty || earlyRecord}>{empty ? "（空内容）" : entry.preview}</RowText>
      <RowFoot>
        <span>
          订阅：
          {subscription ? (
            <PlainButton
              className={ROW_LINK_CLASS}
              title={subscription.managedBy ? "在设置里打开这个渠道" : "在设置里打开这条订阅"}
              onClick={openSubscription}
            >
              {subscription.name}
            </PlainButton>
          ) : (
            <span data-subscription-missing>{view.subscriptionsReady ? (entry.subscriptionId !== undefined ? "已删除的订阅" : "无法确定的订阅") : "…"}</span>
          )}
        </span>
        <span>来自外面，不是你的指令</span>
      </RowFoot>
    </InputShell>
  );
});
