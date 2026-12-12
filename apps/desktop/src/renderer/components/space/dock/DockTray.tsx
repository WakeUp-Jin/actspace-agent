import { useState } from "react";
import { viewActions } from "../model/view-store";
import type { TabKey } from "../model/space-selectors";
import { ApprovalTray } from "./ApprovalTray";
import { StatusPills } from "./StatusPills";
import { awaitingElsewhere, useApprovalQueue } from "./use-approval-queue";

/**
 * 输入区上方的审批托盘和状态胶囊行。和输入框同宽（Composer 的 COMPOSER_WRAP_CLASS），托盘和输入框同边；
 * 胶囊行自己缩进 12px，和状态行同一条线；和输入框之间留 10px，没有胶囊时整块不占位。
 * 成员还没有会话时（远程成员第一次调用之前）输入框不画，这一块单独放在底部。
 */
export function DockTray({ spaceId, tabKey }: { spaceId: string; tabKey: TabKey }) {
  const queue = useApprovalQueue(spaceId, tabKey);
  const elsewhere = awaitingElsewhere(queue.items, tabKey);
  const [trayOpen, setTrayOpen] = useState(false);
  const showTray = trayOpen && elsewhere.length > 0;
  return (
    <div className="mx-auto flex w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),var(--conversation-content-width))] flex-col gap-2 pb-2.5 empty:hidden max-[600px]:w-[calc(100%_-_36px)]">
      {showTray ? (
        <ApprovalTray
          items={elsewhere}
          onView={(item) => viewActions.openTab(spaceId, item.tabKey)}
          onDecide={(item, decision) => queue.decide(item, decision)}
        />
      ) : null}
      <StatusPills
        spaceId={spaceId}
        currentTab={tabKey}
        awaitingCount={elsewhere.length}
        trayOpen={showTray}
        onToggleTray={() => setTrayOpen((open) => !open)}
      />
    </div>
  );
}
