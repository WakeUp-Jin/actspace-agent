import { useState } from "react";
import { Switch } from "../../ui/Switch";
import { SegmentedControl, SettingGroup, SettingRow } from "../SettingsPrimitives";
import type { SectionProps } from "./shared";
import type { SpaceMessageFlow } from "@actspace/shared";

const SPACE_FLOW_OPTIONS: { value: SpaceMessageFlow; label: string }[] = [{ value: "balanced", label: "均衡" }, { value: "detailed", label: "详细" }];

type DisplayToggle = "showTurnCodeChanges" | "simplifyThinking";

export function ConversationDisplaySection({ settingsV4, onUpdateNamespace }: SectionProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const general = settingsV4?.settings.general;
  const change = async (patch: Partial<Record<DisplayToggle, boolean>> & { spaceMessageFlow?: SpaceMessageFlow }) => {
    setSaving(true); setError(null);
    try { await onUpdateNamespace({ namespace: "general", patch }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法保存对话显示设置"); }
    finally { setSaving(false); }
  };
  return <SettingGroup title="对话显示" headingLevel={3}>
    <SettingRow title="显示本轮代码改动"
      control={<Switch checked={general?.showTurnCodeChanges !== false} disabled={!settingsV4 || saving}
        onChange={(enabled) => change({ showTurnCodeChanges: enabled })} ariaLabel="显示本轮代码改动" />} />
    <SettingRow title="简化思考过程" description="思考进行时只显示状态和用时，不展开正文。点击标题仍可查看全文。"
      control={<Switch checked={general?.simplifyThinking !== false} disabled={!settingsV4 || saving}
        onChange={(enabled) => change({ simplifyThinking: enabled })} ariaLabel="简化思考过程" />} />
    <SettingRow title="Space 消息流"
      control={<SegmentedControl<SpaceMessageFlow> size="sm" ariaLabel="Space 消息流" value={general?.spaceMessageFlow === "detailed" ? "detailed" : "balanced"}
        options={SPACE_FLOW_OPTIONS}
        onChange={(value) => { if (settingsV4 && !saving) void change({ spaceMessageFlow: value }); }} />} />
    {error ? <p role="alert" className="text-act-xs text-on-danger">{error}</p> : null}
  </SettingGroup>;
}
