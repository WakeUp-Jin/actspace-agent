import type { AgentDeletePreview, AgentDetail, AgentPatch, AgentRecord, AgentCreateRequest, RosterChange, Unsubscribe } from "@actspace/shared";
import { getBridge } from "./bridge";
import { startSpaceWatch, unwrapSpaceCall, type SpaceWatchHandlers } from "./space-call";

/**
 * 名册（全局 Agent）。每个函数失败时抛 `SpaceCallError`（`error.code`：NOT_FOUND、INVALID_ARGUMENT、CONFLICT、NOT_GLOBAL、UNAVAILABLE ……）。
 * 「留下」（局部 Agent 变全局）就是 `promoteAgent`。
 */

/** 默认只列全局的（名册页）；`"all"` 连局部的也列。 */
export async function listAgents(scope: "global" | "all" = "global"): Promise<AgentRecord[]> {
  return unwrapSpaceCall(getBridge().agents.list({ scope }));
}

export async function getAgent(agentId: string): Promise<AgentRecord | null> {
  return unwrapSpaceCall(getBridge().agents.get(agentId));
}

/** 详情：身份、配置摘要、在哪些 Space 里、最近的记录。 */
export async function getAgentDetail(agentId: string): Promise<AgentDetail | null> {
  return unwrapSpaceCall(getBridge().agents.detail(agentId));
}

export async function createAgent(request: AgentCreateRequest): Promise<AgentRecord> {
  return unwrapSpaceCall(getBridge().agents.create(request));
}

export async function updateAgent(agentId: string, patch: AgentPatch): Promise<AgentRecord> {
  return unwrapSpaceCall(getBridge().agents.update({ agentId, patch }));
}

export async function promoteAgent(agentId: string, name?: string): Promise<AgentRecord> {
  return unwrapSpaceCall(getBridge().agents.promote(name === undefined ? { agentId } : { agentId, name }));
}

/** 删除前要给用户看的影响：它在哪些 Space 里（会被移出）、名下几条会话（保留，变只读）。 */
export async function previewDeleteAgent(agentId: string): Promise<AgentDeletePreview> {
  return unwrapSpaceCall(getBridge().agents.previewDelete(agentId));
}

export async function deleteAgent(agentId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().agents.delete(agentId));
}

/**
 * 订阅名册：先给全局 Agent 现状（`onSnapshot`，Host 重启后会再给），之后推变化（`onChange`：added / updated / promoted / removed）。
 * 返回取消函数，界面卸载时调用。
 */
export function watchAgents(handlers: SpaceWatchHandlers<AgentRecord[], RosterChange>): Unsubscribe {
  return startSpaceWatch({
    key: "agents",
    listen: (listener) => getBridge().events.agentsChanged(listener),
    start: () => unwrapSpaceCall(getBridge().agents.watch(true)),
    stop: () => getBridge().agents.watch(false),
    handlers,
  });
}
