import { useEffect, useState } from "react";
import type { AgentRecord } from "@actspace/shared";
import { watchAgents } from "../../../api/agents";

/**
 * 这条会话有没有长出 Agent：名册事件里出现一个来源为「自进化」、范围为这条会话的新 Agent（后端没有专门的事件）。
 * 返回最近一个；会话切换时清空。订阅和名册页共用同一路推送。
 */
export function useGrownAgent(sessionId: string | null | undefined): AgentRecord | null {
  const [grown, setGrown] = useState<AgentRecord | null>(null);
  useEffect(() => {
    setGrown(null);
    if (!sessionId) return undefined;
    const matches = (agent: AgentRecord) => agent.origin === "evolved" && typeof agent.scope === "object" && "session" in agent.scope && agent.scope.session === sessionId;
    return watchAgents({
      onSnapshot: () => undefined,
      onChange: (change) => {
        // 按本次事件的 id 清除，工作量不随会话长度增长；失败撤回和正常删除都不能保留「留下」入口。
        if (change.type === "removed") setGrown((current) => current?.id === change.agentId ? null : current);
        if (change.type === "added" && matches(change.agent)) setGrown(change.agent);
        // 留下之后（promoted）同一个 Agent 变成全局：卡片和横幅按最新记录显示。
        if (change.type === "promoted" || change.type === "updated") setGrown((current) => (current && current.id === change.agent.id ? change.agent : current));
      },
    });
  }, [sessionId]);
  return grown;
}
