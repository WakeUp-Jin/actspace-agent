import { AGENT_REGISTRY_SERVICE } from "@actspace/agent";
import { requireService, type CordisContext } from "@actspace/cordis-adapter";
import { detectEngine } from "@actspace/engine-driver";
import { registerExternalSubagentTool, SUBAGENT_HOST_PORT, type ExternalSubagentBackend } from "@actspace/subagent";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { CLAUDE_CODE_SUBAGENT_PLUGIN_ID } from "./manifest.js";

export const inject = ["tools.runtime", "agent.registry", "actspace.host.subagents"];

/** 能不能用由驱动判断；进程由 Host 一侧的引擎运行器管，这里只登记工具（agent-subagent-runtime.md「外部子智能体」）。 */
const backend: ExternalSubagentBackend = {
  kind: "claude-code",
  label: "Claude Code",
  toolName: "agent_claude_code",
  available: async () => {
    const status = await detectEngine("claude-code");
    return status.available && status.command ? { ok: true, command: status.command } : { ok: false, reason: status.reason ?? "本机没有找到 claude 命令" };
  },
};

/** Registers `agent_claude_code` only when the engine CLI is usable; otherwise the plugin reports why. */
export async function apply(ctx: CordisContext): Promise<void> {
  const tools = requireService(ctx, TOOL_RUNTIME_SERVICE, "Claude Code subagent plugin");
  const registry = requireService(ctx, AGENT_REGISTRY_SERVICE, "Claude Code subagent plugin");
  const port = requireService(ctx, SUBAGENT_HOST_PORT, "Claude Code subagent plugin");
  const availability = await backend.available();
  const registration = availability.ok
    ? registerExternalSubagentTool(tools, port, backend, CLAUDE_CODE_SUBAGENT_PLUGIN_ID, sessionId => registry.list().find(agent => agent.session.header.sessionId === sessionId && agent.session.header.lineage?.origin !== "delegation")?.scope)
    : undefined;
  ctx.provide?.("tools.subagent-claude-code", Object.freeze({ availability }));
  ctx.effect?.(() => async () => { await registration?.dispose(); });
}
