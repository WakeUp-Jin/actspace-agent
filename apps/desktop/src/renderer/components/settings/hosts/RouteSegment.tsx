import { PlainButton } from "../../ui/PlainButton";
import { SettingTag } from "../SettingsPrimitives";
import { cn } from "../../ui/cn";
import type { ConnectRoute } from "./host-copy";

/**
 * 「添加服务器」②的连接方式分段：「直连」「走 SSH」，每个选项旁跟一个事实标签
 * （直连写要开的端口，走 SSH 写用的别名或「无需开端口」）。`SegmentedControl`（SettingsPrimitives）
 * 的 `label` 只接受纯字符串，放不下这个标签，所以这里按 `HostModelSourcePicker` 里
 * `role="radio"` 的手写单选组写法另建一个小控件，不改共享控件。
 */
export function RouteSegment({ route, onChange, directTag, sshTag, directDisabled = false, disabled = false }: {
  route: ConnectRoute;
  onChange: (route: ConnectRoute) => void;
  directTag: string;
  sshTag: string;
  /** SSH 连接码没有服务器地址，「直连」置灰。 */
  directDisabled?: boolean;
  disabled?: boolean;
}) {
  const option = (value: ConnectRoute, label: string, tag: string, optionDisabled: boolean) => {
    const selected = route === value;
    return (
      <PlainButton
        key={value}
        role="radio"
        aria-checked={selected}
        disabled={optionDisabled}
        onClick={() => onChange(value)}
        className={cn(
          "flex min-h-7 flex-1 flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-act-xs px-2.5 py-1 text-act-sm transition-colors duration-(--motion-fast) disabled:cursor-not-allowed disabled:opacity-45",
          selected ? "bg-surface font-medium text-text-main shadow-act-thumb" : "text-text-muted hover:text-text-main",
        )}
      >
        {label}
        <SettingTag>{tag}</SettingTag>
      </PlainButton>
    );
  };
  return (
    <div role="radiogroup" aria-label="连接方式" className="flex w-full gap-0.5 rounded-act-sm border border-line bg-surface-subtle p-0.5">
      {option("direct", "直连", directTag, directDisabled || disabled)}
      {option("ssh", "走 SSH", sshTag, disabled)}
    </div>
  );
}
