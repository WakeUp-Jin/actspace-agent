import { memo } from "react";
import type { SubscriptionView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { Switch } from "../../ui/Switch";
import { SettingRow } from "../../settings/SettingsPrimitives";
import { SpaceTime } from "../SpaceTime";
import { SourceIconTile } from "./SourcePicker";
import { HEALTH_LABEL, HEALTH_TEXT_CLASS } from "./source-meta";
import { cn } from "../../ui/cn";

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
          <span className={cn("text-act-xs font-normal", HEALTH_TEXT_CLASS[state])}>{HEALTH_LABEL[state]}</span>
        </>
      )}
      description={(
        <>
          <span>{sourceName} · {lastEventAt ? <>上次收到 <SpaceTime at={lastEventAt} /></> : "还没收到过"}</span>
          {state === "error" && reason ? <span role="alert" className="mt-0.5 block text-on-danger">{reason}</span> : null}
        </>
      )}
      control={(
        <>
          <Button variant="secondary" size="sm" aria-label={`编辑「${view.name}」`} onClick={() => onEdit(view.id)}>编辑</Button>
          <Switch checked={enabled} onChange={(next) => onToggle(view.id, next)} ariaLabel={`${view.name} 开关`} />
        </>
      )}
    />
  );
});

/** 「接到这里的渠道」里的一行（V1-07 第 7.3 节）：只读。图标块、渠道名加状态标签、第二行说哪些消息送到这里，右边「去设置」。 */
export const ManagedSubscriptionRow = memo(function ManagedSubscriptionRow({ view, detail, onOpen }: {
  view: SubscriptionView;
  detail: string;
  onOpen: (channelId: string) => void;
}) {
  const { state, reason } = view.status;
  return (
    <SettingRow
      leading={<SourceIconTile kind={view.source} />}
      title={(
        <>
          <span className="min-w-0 truncate">{view.name}</span>
          <span className={cn("text-act-xs font-normal", HEALTH_TEXT_CLASS[state])}>{HEALTH_LABEL[state]}</span>
        </>
      )}
      description={(
        <>
          <span>{detail}</span>
          {state === "error" && reason ? <span role="alert" className="mt-0.5 block text-on-danger">{reason}</span> : null}
        </>
      )}
      control={<Button variant="secondary" size="sm" aria-label={`去设置管理「${view.name}」`} onClick={() => view.managedBy && onOpen(view.managedBy)}>去设置</Button>}
    />
  );
});
