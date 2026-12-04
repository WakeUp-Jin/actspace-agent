import { PlainButton } from "../ui/PlainButton";
import { AgentAvatar } from "../space/avatar/AgentAvatar";
import { useRoster } from "../space/model/use-roster";

/** 左栏主操作里的「Agent 名册」：两个叠着的头像 + 全局 Agent 个数；名册读不到时只剩名字，不占位报错。 */
export function RosterEntry({ className, labelClassName, countClassName, active, onOpen }: {
  className: string;
  labelClassName: string;
  countClassName: string;
  active: boolean;
  onOpen: () => void;
}) {
  const roster = useRoster();
  const shown = roster.status === "ready" ? roster.agents.slice(0, 2) : [];
  return (
    <PlainButton className={className} aria-current={active ? "page" : undefined} onClick={onOpen}>
      {/* 叠着的两个头像比图标列宽 8px：槽位向右伸出，用负外边距把标签留在和其他入口同一条竖线上。 */}
      <span className="-mr-2 flex h-4 w-5.5 shrink-0 items-center justify-start" aria-hidden="true">
        {shown.length === 0 ? <span className="h-3 w-3 rounded-act-xs bg-surface-subtle ring-1 ring-line" /> : (
          <span className="flex">
            {shown.map((agent, index) => (
              <span key={agent.id} className={index === 0 ? "" : "-ml-2.5"}>
                <AgentAvatar id={agent.id} avatar={agent.avatar} size={16} className="ring-1 ring-sidebar" />
              </span>
            ))}
          </span>
        )}
      </span>
      <span className={labelClassName}>Agent 名册</span>
      {roster.status === "ready" && roster.agents.length > 0 ? (
        <span className={countClassName} aria-label={`${roster.agents.length} 个 Agent`}>{roster.agents.length}</span>
      ) : null}
    </PlainButton>
  );
}
