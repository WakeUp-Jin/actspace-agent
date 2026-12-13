import { BUILTIN_ENGINE_AGENT_IDS, DEFAULT_AGENT_ID } from "@actspace/shared";
import { HostError, isRecord } from "@actspace/shared/host-protocol";
import type { HostMethodRegistry } from "./rpc.js";
import type { HostRequestContext } from "./server.js";

const engines = new Set<string>(Object.values(BUILTIN_ENGINE_AGENT_IDS));

/** A model selection cannot make an unavailable external engine runnable. */
export async function admitAgent(registry: HostMethodRegistry, context: HostRequestContext,
  agentId: string | null | undefined, hasModel: boolean): Promise<void> {
  if (hasModel && (!agentId || agentId === DEFAULT_AGENT_ID)) return;
  const result = agentId && registry.capabilities()["agents.get"]
    ? await registry.resolve("agents.get")({ agentId }, context) : null;
  const record = isRecord(result) && result.ok === true && isRecord(result.value) && result.value.id === agentId
    ? result.value : undefined;
  const runnable = record?.runnable === true && !record.server && record.origin !== "server";
  if (record?.engine || (agentId && engines.has(agentId))) {
    if (!record?.engine || !runnable)
      throw new HostError("FORBIDDEN", "NO_MODEL_CONFIGURED: 外部引擎不可用，请检查安装和登录状态。");
  } else if (agentId && agentId !== DEFAULT_AGENT_ID && !record) {
    throw new HostError("FORBIDDEN", "找不到会话所属的 Agent，这条会话只读。");
  } else if (!hasModel && !runnable) {
    throw new HostError("FORBIDDEN", "NO_MODEL_CONFIGURED: 请先设置可用的聊天模型。");
  }
}
