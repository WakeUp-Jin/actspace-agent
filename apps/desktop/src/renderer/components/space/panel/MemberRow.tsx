import { memo, type KeyboardEvent } from "react";
import { Settings, X } from "lucide-react";
import type { SpaceMemberView } from "@actspace/shared";
import { IconButton } from "../../ui/IconButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { TemporaryTag } from "../roster/TemporaryTag";
import { engineOfAgentId } from "../roster/engine-agent";

export type MemberRowProps = {
  /** 成员对象的引用只在它自己变化时才变（applyMemberStatus 保证），memo 才有用。 */
  member: SpaceMemberView;
  /** 一句话（`memberLine`）。字符串，比较的是值。 */
  line: string;
  current: boolean;
  /** 已归档：没有齿轮和 ×。 */
  readOnly: boolean;
  /** 本次分组变化里新出现的行，播 rise。 */
  fresh: boolean;
  onOpen: (agentId: string) => void;
  onSettings: (agentId: string) => void;
  onRemove: (agentId: string) => void;
};

const FAINT_STATUS: ReadonlySet<SpaceMemberView["status"]> = new Set(["idle", "stopped", "halted"]);

/** 成员面板的一行（规范 10.3）。整行可点，里面有齿轮和 ×，所以用 role=button 的 div，不嵌套 button。 */
export const MemberRow = /* @__PURE__ */ memo(function MemberRow({ member, line, current, readOnly, fresh, onOpen, onSettings, onRemove }: MemberRowProps) {
  const open = () => onOpen(member.agentId);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };
  return (
    <div
      role="button"
      tabIndex={0}
      data-row={member.agentId}
      aria-current={current}
      title={member.name}
      className={`space-row-flip group flex h-9 w-full min-w-0 items-center gap-2 rounded-act-md py-0 pl-2 pr-1.5 text-left transition-colors duration-(--motion-fast) hover:bg-hover-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring [cursor:pointer] ${current ? "bg-selected" : ""} ${fresh ? "space-row-fresh" : ""}`}
      onClick={open}
      onKeyDown={onKeyDown}
    >
      <AgentAvatar
        id={member.agentId} avatar={member.avatar} size={22} local={member.local}
        working={member.status === "working"} awaiting={member.status === "awaiting-decision"}
      />
      <span className={`max-w-[46%] shrink overflow-hidden text-ellipsis whitespace-nowrap text-act-sm text-text-main ${member.status === "has-result" ? "font-semibold" : "font-medium"}`}>
        {member.name}
      </span>
      {engineOfAgentId(member.agentId) ? <TemporaryTag /> : null}
      {member.local ? (
        <span className="shrink-0 rounded-act-xs bg-surface-subtle px-1.5 text-act-xxs text-text-muted" title="局部：只在这个 Space">只在这个 Space</span>
      ) : null}
      <span className={`min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-act-xs ${FAINT_STATUS.has(member.status) ? "text-text-faint" : "text-text-muted"}`}>{line}</span>
      {readOnly ? null : (
        <span className="flex shrink-0 opacity-0 transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100">
          <IconButton label="设置" size="xs" onClick={(event) => { event.stopPropagation(); onSettings(member.agentId); }}><Settings size={13} /></IconButton>
          <IconButton label="移出" size="xs" onClick={(event) => { event.stopPropagation(); onRemove(member.agentId); }}><X size={13} /></IconButton>
        </span>
      )}
    </div>
  );
});
