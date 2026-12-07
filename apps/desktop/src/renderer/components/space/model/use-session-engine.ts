import type { AgentEngine } from "@actspace/shared";
import type { ClientSessionCell } from "@actspace/client/sessions";
import { useProjectionSelect } from "../../../session/SessionProjectionContext";
import { engineOfAgentId } from "../roster/engine-agent";

const selectOwnerAgentId = (cell: ClientSessionCell | null): string | null => cell?.snapshot?.ownerAgentId ?? null;

/** 这个会话属于哪个外部引擎 Agent（Claude Code、Codex）；不是引擎会话时是 undefined。按会话所属 Agent 的固定 id 认，不用等名册。 */
export function useSessionEngine(sessionId: string | null | undefined): AgentEngine | undefined {
  const owner = useProjectionSelect(selectOwnerAgentId, Object.is, sessionId ?? null);
  return engineOfAgentId(owner);
}
