import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import type { ConnectRoute } from "./host-copy";

/**
 * 「添加服务器」②的连接方式分段：「直连」「走 SSH」，每个选项后面跟一句小字
 * （直连写要开的端口，走 SSH 写用的别名或「无需开端口」）。`SegmentedControl`（SettingsPrimitives）
 * 的 `label` 只接受纯字符串，放不下这句小字，所以这里按 `HostModelSourcePicker` 里
 * `role="radio"` 的手写单选组写法另建一个小控件，不改共享控件。窄屏下撑满，小字换到选项名下面。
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
          "flex min-h-7 items-center justify-center gap-x-2 rounded-act-xs px-2.5 py-1 text-act-sm transition-colors duration-(--motion-fast) disabled:cursor-not-allowed disabled:opacity-45 max-[600px]:flex-1 max-[600px]:flex-col",
          selected ? "bg-surface font-medium text-text-main shadow-act-thumb" : "text-text-muted hover:text-text-main",
        )}
      >
        {label}
        <span className="text-act-xs font-normal text-text-faint">{tag}</span>
      </PlainButton>
    );
  };
  return (
    <div role="radiogroup" aria-label="连接方式" className="inline-flex max-w-full gap-0.5 rounded-act-sm bg-surface-subtle p-0.5 max-[600px]:flex max-[600px]:w-full">
      {option("direct", "直连", directTag, directDisabled || disabled)}
      {option("ssh", "走 SSH", sshTag, disabled)}
    </div>
  );
}
