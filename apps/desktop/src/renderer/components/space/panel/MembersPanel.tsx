import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import type { MemberStatus } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { AddMemberDialog } from "../dialogs/AddMemberDialog";
import { MemberSettingsDialog } from "../dialogs/MemberSettingsDialog";
import { RemoveMemberDialog } from "../dialogs/RemoveMemberDialog";
import { groupMembers, memberLine, STATUS_LABEL, type TabKey } from "../model/space-selectors";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { useSpaceView, viewActions } from "../model/view-store";
import { STATUS_TEXT_CLASS } from "../status/StatusMark";
import { MemberRow } from "./MemberRow";
import { ServerMemberRow } from "./ServerMemberRow";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { useFlipRows } from "./use-flip-rows";
import { cn } from "../../ui/cn";

export type MembersPanelProps = { spaceId: string; tabKey: TabKey; compact?: boolean };

/** 分组结构变化（谁在哪一组）时加一，FLIP 据此让行平滑移动。 */
function useLayoutRevision(signature: string): number {
  const ref = useRef({ signature, revision: 0 });
  if (ref.current.signature !== signature) ref.current = { signature, revision: ref.current.revision + 1 };
  return ref.current.revision;
}

/** 右栏「成员」（规范 10.3）：按状态分组，组头可折叠；点行开它的标签；悬停有设置和移出。 */
export function MembersPanel({ spaceId, tabKey, compact = false }: MembersPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const [collapsed, setCollapsed] = useState<ReadonlySet<MemberStatus>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [settingsOf, setSettingsOf] = useState<string | null>(null);
  const [removeOf, setRemoveOf] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const targetHead = useRef<HTMLButtonElement>(null);
  const jump = useSpaceView(({ memberJump }) => memberJump?.spaceId === spaceId && memberJump.tab === tabKey ? memberJump : null);

  // 定位时先按展开后的高度布局，否则位于列表末尾的成员会被裁掉。提示消退后也保持展开。
  useLayoutEffect(() => {
    if (!jump || model.phase === "loading") return;
    const head = targetHead.current;
    if (!head) {
      viewActions.clearMemberJump(jump);
      return;
    }
    setCollapsed((current) => {
      if (!current.has(jump.status)) return current;
      const next = new Set(current);
      next.delete(jump.status);
      return next;
    });
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    head.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    const timer = setTimeout(() => viewActions.clearMemberJump(jump), 1800);
    return () => clearTimeout(timer);
  }, [jump, model.phase]);

  const members = model.detail?.members;
  const groups = useMemo(() => groupMembers(members ?? []), [members]);
  const board = model.board.status === "ready" ? model.board.value : null;
  const signature = groups.map((group) => `${group.status}:${group.members.map((member) => member.agentId).join(",")}`).join("|");
  const revision = useLayoutRevision(signature);
  const fresh = useFlipRows(rootRef, revision);
  const memberIds = useMemo(() => (members ?? []).map((member) => member.agentId), [members]);

  const onOpen = useCallback((agentId: string) => viewActions.openTab(spaceId, agentId, { closePanel: compact }), [spaceId, compact]);
  const onSettings = useCallback((agentId: string) => setSettingsOf(agentId), []);
  const onRemove = useCallback((agentId: string) => setRemoveOf(agentId), []);
  const toggleGroup = useCallback((status: MemberStatus) => {
    if (jump?.status === status) viewActions.clearMemberJump(jump);
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(status)) next.add(status);
      return next;
    });
  }, [jump]);

  const retry = useCallback(() => actions?.retry(), [actions]);
  // 一句话要读看板；看板读不到时只影响一句话，不挡住成员列表。
  const gate = gatePanel(model, [], retry);
  if (gate) return <div>{gate}</div>;
  if (!model.detail) return null;

  const archived = model.detail.space.state === "archived";
  const settingsMember = settingsOf ? model.detail.members.find((member) => member.agentId === settingsOf) : undefined;
  const removeMember = removeOf ? model.detail.members.find((member) => member.agentId === removeOf) : undefined;

  return (
    <div data-panel="members">
      <div className="flex items-center gap-2 px-1 pb-2.5 pt-0.5">
        <span className="flex-1 text-act-xs text-text-faint">{model.detail.members.length} 个成员</span>
        {archived ? null : (
          <Button variant="secondary" size="xs" onClick={() => setAdding(true)}><Plus size={12} aria-hidden="true" />加成员</Button>
        )}
      </div>
      {groups.length === 0 ? (
        <PanelEmptyText>这个 Space 还没有成员。从名册里加，或者让协调 Agent 去拉。</PanelEmptyText>
      ) : (
        <div ref={rootRef}>
          {groups.map((group) => {
            const targeted = jump?.status === group.status;
            const closed = !targeted && collapsed.has(group.status);
            const awaiting = group.status === "awaiting-decision";
            return (
              <div key={group.status} className="mb-1.5" data-group={group.status}>
                <PlainButton
                  ref={targeted ? targetHead : undefined}
                  aria-expanded={!closed}
                  className={cn(
                    "flex h-[30px] w-full items-center gap-1.5 rounded-act-sm py-0 pl-1.5 pr-2.5 text-act-xs transition-colors duration-(--motion-fast) motion-reduce:transition-none hover:bg-hover-overlay [cursor:pointer]",
                    awaiting ? "bg-warning-soft font-semibold text-warning" : "font-medium",
                    !awaiting && (targeted ? "bg-info-soft" : "bg-surface-subtle"),
                    !awaiting && STATUS_TEXT_CLASS[group.status],
                  )}
                  onClick={() => toggleGroup(group.status)}
                >
                  <ChevronDown size={13} aria-hidden="true" className={cn("shrink-0 transition-transform duration-(--motion-base)", closed && "-rotate-90")} />
                  <span>{STATUS_LABEL[group.status]}</span>
                  <span className="font-normal tabular-nums opacity-70">{group.members.length}</span>
                </PlainButton>
                <div
                  aria-hidden={closed}
                  {...({ inert: closed ? "" : undefined } as object)}
                  className={cn(
                    "grid", targeted ? "transition-none" : "transition-[grid-template-rows,opacity] duration-(--motion-slow) ease-(--ease-standard)",
                    closed ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]",
                  )}
                >
                  <div className="flex min-h-0 flex-col gap-px overflow-hidden pt-0.5">
                    {group.members.map((member) => member.location === "server" ? (
                      <ServerMemberRow
                        key={member.agentId} member={member} current={tabKey === member.agentId}
                        readOnly={archived} fresh={fresh.has(member.agentId)}
                        onOpen={onOpen} onSettings={onSettings} onRemove={onRemove}
                      />
                    ) : (
                      <MemberRow
                        key={member.agentId} member={member} line={memberLine(member, board)} current={tabKey === member.agentId}
                        readOnly={archived} fresh={fresh.has(member.agentId)}
                        onOpen={onOpen} onSettings={onSettings} onRemove={onRemove}
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {archived ? null : <AddMemberDialog open={adding} onOpenChange={setAdding} spaceId={spaceId} memberAgentIds={memberIds} />}
      {archived || !settingsMember ? null : (
        <MemberSettingsDialog open onOpenChange={(open) => { if (!open) setSettingsOf(null); }} member={settingsMember} />
      )}
      {archived || !removeMember ? null : (
        <RemoveMemberDialog open onOpenChange={(open) => { if (!open) setRemoveOf(null); }} spaceId={spaceId} member={removeMember} />
      )}
    </div>
  );
}
