import { Ghost } from "lucide-react";
import { PlainButton } from "../ui/PlainButton";
import { useRoster } from "../space/model/use-roster";

/** 左栏主操作里的「Agent 名册」：Ghost 线条图标 + 全局 Agent 个数，和其他入口同一套风格；名册读不到时只剩名字，不占位报错。 */
export function RosterEntry({ className, labelClassName, countClassName, active, onOpen }: {
  className: string;
  labelClassName: string;
  countClassName: string;
  active: boolean;
  onOpen: () => void;
}) {
  const roster = useRoster();
  return (
    <PlainButton className={className} aria-current={active ? "page" : undefined} onClick={onOpen}>
      <Ghost size={14} />
      <span className={labelClassName}>Agent 名册</span>
      {roster.status === "ready" && roster.agents.length > 0 ? (
        <span className={countClassName} aria-label={`${roster.agents.length} 个 Agent`}>{roster.agents.length}</span>
      ) : null}
    </PlainButton>
  );
}
