import { Fragment, memo, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { SPACE_MESSAGE_PREVIEW_CHARS, type SpaceMessageFlow, type SpaceParty } from "@actspace/shared";
import { MarkdownProse } from "../../messages/MarkdownProse";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { ActSpaceMark } from "./ActSpaceMark";
import { QUIET_PROSE_CLASS } from "./quiet-prose";
import { externalSenderName, isOpaqueUserId, partyKey, resolveParty, type ResolvedParty, type TabKey } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { sourceIconOf } from "../panel/SourceIcon";
import { useSourceDefinitions } from "../settings/source-meta";
import { useOpen } from "../session/open-state";
import type { TrafficItem } from "../session/space-timeline";
import { clockText } from "./clock-text";
import { EventShell, LINK_CLASS } from "./event-shell";
import { PartyAvatar } from "./party";
import { useEventHighlight } from "./use-event-highlight";
import { useExternalView } from "./use-external-view";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

/** 一行来往对着谁。`key` 为空的（外部来源、已删除的成员）名字不能点。 */
type Peer = {
  readonly key: TabKey | null;
  readonly name: string;
  readonly party: ResolvedParty | null;
  readonly source: string | null;
  /** 「详细」里名字的颜色序号（0–5）；外部来源和协调 Agent 没有。 */
  readonly color: number | null;
};
type View = {
  readonly direction: "in" | "out";
  readonly peers: readonly Peer[];
  readonly all: boolean;
  readonly spaceAvatar: number;
  /** 看板通知的当前文字和是否撤回。 */
  readonly notice: { readonly text: string; readonly withdrawn: boolean } | null;
};

const MEMBER_COLOR_COUNT = 6;
const NAME_CLASSES = ["text-space-member-1", "text-space-member-2", "text-space-member-3", "text-space-member-4", "text-space-member-5", "text-space-member-6"] as const;
/** 名字超过这么多个写「等 N 位」。 */
const NAMES_SHOWN = 3;

function useTrafficView(spaceId: string, tabKey: TabKey, item: TrafficItem, externalName: string | undefined): View {
  const { event, reply } = item;
  return useSpaceSlice<View>(spaceId, (model) => {
    const detail = model.detail;
    const empty: View = { direction: "in", peers: [], all: false, spaceAvatar: 1, notice: null };
    if (!detail) return empty;
    const peer = (party: SpaceParty): Peer => {
      const resolved = resolveParty(detail, party);
      const member = party.kind === "agent" ? detail.members.findIndex((entry) => entry.agentId === party.agentId) : -1;
      const clickable = resolved.kind === "coordinator" || (resolved.kind === "agent" && !resolved.deleted);
      return {
        key: clickable ? partyKey(party) : null,
        name: party.kind === "external" ? externalName ?? party.source : resolved.kind === "user" ? "你" : resolved.name,
        party: resolved,
        source: party.kind === "external" ? party.source : null,
        color: member < 0 ? (party.kind === "agent" ? 0 : null) : member % MEMBER_COLOR_COUNT,
      };
    };
    const base = { ...empty, spaceAvatar: detail.space.avatar };
    if (event.type === "board") {
      const id = event.key.replace(/^notice:/, "");
      const found = model.board.status === "ready" ? model.board.value.notices.find((entry) => entry.id === id) : undefined;
      const author: SpaceParty = !found || found.author.kind === "coordinator" ? { kind: "coordinator" } : { kind: "agent", agentId: found.author.agentId };
      const notice = { text: found?.text ?? event.text, withdrawn: found?.withdrawnAt !== undefined };
      return partyKey(author) === tabKey ? { ...base, direction: "out", all: true, notice } : { ...base, peers: [peer(author)], notice };
    }
    const entry = reply && event.type === "external" ? event.reply ?? event.entry : event.entry;
    if (reply) {
      // 回复写给原来说话的人。
      const to = event.type === "external" ? event.entry.from : entry.to[0];
      return { ...base, direction: "out", peers: to ? [peer(to)] : [] };
    }
    if (partyKey(entry.from) !== tabKey) return { ...base, peers: [peer(entry.from)] };
    const others = detail.members.filter((member) => member.agentId !== tabKey);
    const all = others.length >= 2 && others.every((member) => entry.to.some((party) => party.kind === "agent" && party.agentId === member.agentId));
    return { ...base, direction: "out", all, peers: all ? [] : entry.to.map(peer) };
  }, jsonEqual);
}

/** 外部发送人的名字：没有名字或只有内部 id 时用渠道名（订阅名）或来源的显示名。 */
function useExternalSender(spaceId: string, item: TrafficItem): { name: string | undefined; view: ReturnType<typeof useExternalView> } {
  const { event } = item;
  const external = event.type === "external" || event.type === "reply" ? event.entry : null;
  const party = external ? (external.kind === "external" ? external.from : external.to[0]) : undefined;
  const source = party?.kind === "external" ? party.source : "";
  const view = useExternalView(spaceId, source, external?.eventId, external?.subscriptionId);
  const definitions = useSourceDefinitions();
  if (party?.kind !== "external") return { name: undefined, view };
  const sourceName = (definitions.status === "ready" ? definitions.sources.find((entry) => entry.kind === source)?.displayName : undefined) ?? source;
  const name = externalSenderName(party, () => (isOpaqueUserId(party.name) ? view.subscription?.name : undefined) ?? sourceName);
  return { name, view };
}

/** 展开后看的正文；「详细」里一行上也用它。`fullText` 是会话里读到或发出的原文，没有就用流水预览。 */
export function trafficBody(item: TrafficItem, notice: string | undefined, fullText: string | undefined): string {
  if (item.event.type === "board") return notice ?? item.event.text;
  const entry = item.reply && item.event.type === "external" ? item.event.reply ?? item.event.entry : item.event.entry;
  if (fullText?.trim()) return fullText;
  const preview = entry.preview;
  if (!preview.trim()) return "（空内容）";
  return [...preview].length >= SPACE_MESSAGE_PREVIEW_CHARS ? `${preview}…` : preview;
}

const firstParagraph = (body: string): string => body.trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, " ") ?? "";

function PeerIcon({ peer, detailed, spaceAvatar }: { peer: Peer; detailed: boolean; spaceAvatar: number }): ReactNode {
  if (peer.source !== null) {
    const Icon = sourceIconOf(peer.source);
    return <span className="inline-grid size-4 shrink-0 place-items-center" data-source-icon={peer.source} aria-hidden="true"><Icon size={14} /></span>;
  }
  if (!detailed) return <ActSpaceMark />;
  return peer.party ? <PartyAvatar party={peer.party} size={16} spaceAvatar={spaceAvatar} /> : null;
}

const NAME_BUTTON_CLASS = "pointer-events-auto min-w-0 truncate rounded-act-xs font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring";

/**
 * 一行来往（front-space-消息流收敛.md 第 4 节）：「收到 … 的消息」「发消息给 …」。整行点开看全文，点名字开它的标签。
 */
export const TrafficRow = memo(function TrafficRow({ item, spaceId, tabKey, mode, fullText, onRetry, onOpenWorkspaceFile }: {
  item: TrafficItem;
  spaceId: string;
  tabKey: TabKey;
  mode: SpaceMessageFlow;
  fullText?: string | undefined;
  onRetry: (eventId: string) => void;
  onOpenWorkspaceFile?: ((path: string, line?: number) => void) | undefined;
}) {
  const [open, toggle] = useOpen(item.key);
  const lit = useEventHighlight(spaceId, item.key);
  const sender = useExternalSender(spaceId, item);
  const view = useTrafficView(spaceId, tabKey, item, sender.name);
  const detailed = mode === "detailed";
  const body = trafficBody(item, view.notice?.text, fullText);
  const verb = detailed ? (view.direction === "in" ? "收到" : "发给") : view.direction === "in" ? "收到" : "发消息给";
  const shown = view.peers.slice(0, NAMES_SHOWN);
  const label = `${verb} ${view.all ? "所有人" : view.peers.map((peer) => peer.name).join("、")}${!detailed && view.direction === "in" ? " 的消息" : ""}`;
  const eventId = item.event.type === "external" || item.event.type === "reply" ? item.event.entry.eventId : undefined;
  const failed = item.reply && sender.view.status === "failed";
  return (
    <EventShell eventKey={item.key} lit={lit} label={view.direction === "in" ? "收到的消息" : "发出的消息"}>
      <div className="group/traffic relative flex min-w-0 items-center gap-2 px-[var(--conversation-text-inset)] text-act-sm leading-5">
        <PlainButton className="absolute inset-0 size-full rounded-act-sm" aria-expanded={open} aria-label={label} onClick={toggle} />
        <span className="pointer-events-none relative flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
          <span className="shrink-0 text-text-muted">{verb}</span>
          {view.all ? <span className="shrink-0 font-semibold text-text-main">所有人</span> : (
            <span className="flex min-w-0 items-center">
              {shown.map((peer, index) => {
                const tone = detailed && peer.source !== null ? "text-space-member-external" : detailed && peer.color !== null ? NAME_CLASSES[peer.color] : "text-text-main";
                return (
                  <Fragment key={`${peer.name}:${index}`}>
                    {index > 0 ? <span className="text-text-muted">、</span> : null}
                    <span className={cn("inline-flex min-w-0 items-center gap-1", tone)} data-peer>
                      <PeerIcon peer={peer} detailed={detailed} spaceAvatar={view.spaceAvatar} />
                      {peer.key ? (
                        <PlainButton className={NAME_BUTTON_CLASS} onClick={() => viewActions.openTab(spaceId, peer.key as TabKey)}>{peer.name}</PlainButton>
                      ) : <span className="truncate font-semibold">{peer.name}</span>}
                    </span>
                  </Fragment>
                );
              })}
              {view.peers.length > NAMES_SHOWN ? <span className="ml-1 text-text-muted">等 {view.peers.length} 位</span> : null}
            </span>
          )}
          {!detailed && view.direction === "in" ? <span className="shrink-0 text-text-muted">的消息</span> : null}
          {detailed && !open ? <span className={cn("min-w-0 flex-1 truncate text-text-muted", view.notice?.withdrawn && "line-through")} data-traffic-preview>{firstParagraph(body)}</span> : null}
        </span>
        {/* 放不下时失败原因先缩短（最多占三成半），预览和「重发」留着；再窄才截名字。 */}
        {item.reply ? (
          <span className={cn("pointer-events-none relative flex min-w-0 max-w-[35%] shrink-0 items-center gap-2 text-act-xs", failed ? "text-danger" : "text-text-faint")} data-reply-status={sender.view.status}>
            <span className="truncate">{failed ? `没发出去${sender.view.error ? `：${sender.view.error}` : ""}` : sender.view.status === "sending" ? "发送中" : "已发出"}</span>
            {failed && eventId ? (
              <PlainButton className={cn(LINK_CLASS, "pointer-events-auto shrink-0")} onClick={() => onRetry(eventId)}>重发</PlainButton>
            ) : null}
          </span>
        ) : null}
        <span className={cn("pointer-events-none relative flex shrink-0 items-center gap-1 text-act-xxs tabular-nums text-text-faint opacity-0 group-hover/traffic:opacity-100 group-focus-within/traffic:opacity-100", open && "opacity-100")} data-traffic-meta>
          {clockText(item.at)}
          <ChevronRight size={13} className={cn("transition-transform motion-reduce:transition-none", open && "rotate-90")} aria-hidden="true" />
        </span>
      </div>
      {open ? (
        <div className={cn(QUIET_PROSE_CLASS, "px-[var(--conversation-text-inset)] py-1 text-act-sm leading-relaxed text-text-muted [overflow-wrap:anywhere]", view.notice?.withdrawn && "line-through")} data-traffic-body>
          <MarkdownProse content={body} onOpenWorkspaceFile={onOpenWorkspaceFile} />
        </div>
      ) : null}
    </EventShell>
  );
});
