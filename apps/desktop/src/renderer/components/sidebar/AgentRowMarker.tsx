import { AgentAvatar } from "../space/avatar/AgentAvatar";
import { useAgent } from "../space/model/use-roster";
import type { SessionUiStatusKind } from "./session-status";

/** 已删除的 Agent 在会话行上写的名字（界面规范第 2 节）。 */
export const DELETED_AGENT_NAME = "已删除的 Agent";

/**
 * 属于某个 Agent 的会话行，行首的头像（16px，占原来状态点的位置）。
 * 运行中外圈转光环，等待审批右下角黄点低频闪烁；失败、未读在右下角画小点，空闲什么都不加。
 * Agent 已被删：灰色占位头像。读取中或读取失败（不知道在不在）：不画头像，保持这一格的宽度，避免行抖动。
 */
export function AgentRowMarker({ agentId, status }: { agentId: string; status: SessionUiStatusKind }) {
  const lookup = useAgent(agentId);
  if (lookup.status === "loading" || lookup.status === "unreadable") return <span aria-hidden="true" className="block h-4 w-4" />;
  const agent = lookup.agent;
  return (
    <span className="relative inline-flex">
      <AgentAvatar
        id={agentId}
        avatar={agent?.avatar ?? null}
        size={16}
        local={agent ? agent.scope !== "global" : false}
        deleted={lookup.status === "missing"}
        working={status === "running"}
        awaiting={status === "waiting_approval"}
      />
      {status === "failed" ? <span aria-hidden="true" className="absolute -bottom-px -right-px size-1.5 rounded-act-pill border border-sidebar bg-danger" /> : null}
      {status === "unread" ? <span aria-hidden="true" className="absolute -bottom-px -right-px size-1.5 rounded-act-pill border border-sidebar bg-success" /> : null}
    </span>
  );
}

/** 标题后面的小字：Agent 的名字；已删除写「已删除的 Agent」。 */
export function AgentRowName({ agentId, className }: { agentId: string; className: string }) {
  const lookup = useAgent(agentId);
  if (lookup.status === "loading" || lookup.status === "unreadable") return null;
  const name = lookup.status === "missing" ? DELETED_AGENT_NAME : lookup.agent.name;
  return <span className={className} title={name}>{name}</span>;
}
