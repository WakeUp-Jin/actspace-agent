import type { AgentEngine } from "@actspace/shared";
import type { ClientSessionCell } from "@actspace/client/sessions";
import { useProjectionSelect } from "../../../session/SessionProjectionContext";
import { engineOfAgentId, hasNarrowInput } from "../roster/engine-agent";

const selectOwnerAgentId = (cell: ClientSessionCell | null): string | null => cell?.snapshot?.ownerAgentId ?? null;

/** 这个会话属于哪个外部引擎 Agent（Claude Code、Codex）；不是引擎会话时是 undefined。按会话所属 Agent 的固定 id 认，不用等名册。 */
export function useSessionEngine(sessionId: string | null | undefined): AgentEngine | undefined {
  const owner = useProjectionSelect(selectOwnerAgentId, Object.is, sessionId ?? null);
  return engineOfAgentId(owner);
}

/** 这个会话的输入区要不要收窄：外部引擎会话和服务器成员会话一样。 */
export function useSessionNarrowInput(sessionId: string | null | undefined): boolean {
  const owner = useProjectionSelect(selectOwnerAgentId, Object.is, sessionId ?? null);
  return hasNarrowInput(owner);
}
