import { memo, useCallback, useMemo } from "react";
import type { MemberStatus } from "@actspace/shared";
import { pillCounts, STATUS_LABEL, type TabKey } from "../model/space-selectors";
import { useSpaceModel } from "../model/space-store-registry";
import { viewActions } from "../model/view-store";
import { StatusMark, STATUS_TEXT_CLASS } from "../status/StatusMark";
import { PlainButton } from "../../ui/PlainButton";

// 状态胶囊行（界面规范第 9 节）：第一颗「N 等你决定」开关审批托盘，后面是出错、工作中、有结果、空闲，数量 0 的不显示。
// Space 已归档时整行不显示，由调用方判断。
const WRAP_CLASS =
  "mx-auto flex w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),var(--conversation-content-width))] flex-wrap items-center gap-1.5 max-[600px]:w-[calc(100%_-_36px)]";
const PILL_CLASS =
  "inline-flex h-[26px] items-center gap-1.5 rounded-act-pill px-2.5 text-act-xs transition-[background-color,color] duration-(--motion-fast) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring";
const PILL_IDLE_CLASS = "bg-surface-subtle text-text-muted hover:bg-hover-overlay hover:text-text-main";
const PILL_WARN_CLASS = "bg-warning-soft font-medium text-on-warning aria-expanded:shadow-[inset_0_0_0_1px_var(--act-color-border-strong)]";

export type StatusPillsProps = {
  spaceId: string;
  currentTab: TabKey;
  /** 待审批的操作数，不含正在看的成员；0 不显示第一颗。 */
  awaitingCount: number;
  trayOpen: boolean;
  onToggleTray: () => void;
};

const MemberPill = memo(function MemberPill({ status, count, onOpen }: { status: MemberStatus; count: number; onOpen: (status: MemberStatus) => void }) {
  return (
    <PlainButton type="button" className={`${PILL_CLASS} ${PILL_IDLE_CLASS}`} onClick={() => onOpen(status)}>
      <span className={STATUS_TEXT_CLASS[status]}><StatusMark status={status} /></span>
      <span>{count} {STATUS_LABEL[status]}</span>
    </PlainButton>
  );
});

export const StatusPills = memo(function StatusPills({ spaceId, currentTab, awaitingCount, trayOpen, onToggleTray }: StatusPillsProps) {
  const detail = useSpaceModel(spaceId).detail;
  const counts = useMemo(() => (detail ? pillCounts(detail) : []), [detail]);
  const openMembers = useCallback(() => {
    viewActions.selectPanelTab(spaceId, currentTab, "members");
    viewActions.setPanelOpen(true);
  }, [spaceId, currentTab]);
  if (awaitingCount <= 0 && counts.length === 0) return null;
  return (
    <div className={WRAP_CLASS} role="group" aria-label="成员状态">
      {awaitingCount > 0 ? (
        <PlainButton type="button" className={`${PILL_CLASS} ${PILL_WARN_CLASS}`} aria-expanded={trayOpen} onClick={onToggleTray}>
          <StatusMark status="awaiting-decision" />
          <span>{awaitingCount} {STATUS_LABEL["awaiting-decision"]}</span>
        </PlainButton>
      ) : null}
      {counts.map((pill) => <MemberPill key={pill.status} status={pill.status} count={pill.count} onOpen={openMembers} />)}
    </div>
  );
});
