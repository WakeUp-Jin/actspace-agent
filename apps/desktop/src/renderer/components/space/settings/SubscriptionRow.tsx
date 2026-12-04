import { memo } from "react";
import type { SubscriptionView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { SettingRow, Toggle } from "../../settings/SettingsPrimitives";
import { agoText } from "../roster/roster-format";
import { SourceIconTile } from "./SourcePicker";
import { HEALTH_LABEL, HEALTH_TEXT_CLASS } from "./source-meta";

/** 订阅列表的一行（规范 11）：来源图标块、名字加状态标签、「来源名 · 上次收到 X」、出错原因、「编辑」、开关。 */
export const SubscriptionRow = memo(function SubscriptionRow({ view, sourceName, enabled, onEdit, onToggle }: {
  view: SubscriptionView;
  sourceName: string;
  /** 开关现在的样子（保存中先按新值显示）。 */
  enabled: boolean;
  onEdit: (id: string) => void;
  onToggle: (id: string, next: boolean) => void;
}) {
  const { state, reason, lastEventAt } = view.status;
  return (
    <SettingRow
      leading={<SourceIconTile kind={view.source} />}
      title={(
        <>
          <span className="min-w-0 truncate">{view.name}</span>
          <span className={`text-act-xs font-normal ${HEALTH_TEXT_CLASS[state]}`}>{HEALTH_LABEL[state]}</span>
        </>
      )}
      description={(
        <>
          <span>{sourceName} · {lastEventAt ? `上次收到 ${agoText(lastEventAt)}` : "还没收到过"}</span>
          {state === "error" && reason ? <span role="alert" className="mt-0.5 block text-on-danger">{reason}</span> : null}
        </>
      )}
      control={(
        <>
          <Button variant="secondary" size="sm" aria-label={`编辑「${view.name}」`} onClick={() => onEdit(view.id)}>编辑</Button>
          <Toggle checked={enabled} onChange={(next) => onToggle(view.id, next)} ariaLabel={`${view.name} 开关`} />
        </>
      )}
    />
  );
});
