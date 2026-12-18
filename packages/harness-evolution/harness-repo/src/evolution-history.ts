import type { EvolutionHistoryEntry } from "@actspace/shared";
import { BASE_AGENT_ID } from "./agent-layout.js";
import { history } from "./merge.js";

/** Host 自己开的修改（设置页开关插件包）写的会话 id；它不是哪个对话。 */
const HOST_SESSION = "host";

/**
 * 自进化页「历史」要的结构（V2-03 §3.6）：`main` 上的提交和 `refs/archive/` 下的归档，主动和被动的都有，一次读全部，
 * 最新的在前。标题是修改的「目的」；会话标题不在这里查（要查会话库），页面拿 `sessionId` 自己补。
 */
export async function evolutionHistory(dataRoot: string, filter: { agentId?: string } = {}): Promise<EvolutionHistoryEntry[]> {
  const { commits, archived } = await history(dataRoot, "all");
  const entries: EvolutionHistoryEntry[] = [];
  for (const commit of commits) {
    const fields = commit.fields;
    if (!fields) continue; // 初始提交和绕过流程的手改，不是一次修改
    if (filter.agentId !== undefined && (fields.agent ?? BASE_AGENT_ID) !== filter.agentId) continue;
    entries.push({
      id: commit.commit, ref: commit.commit, ...(fields.agent ? { agentId: fields.agent } : {}), title: fields.purpose || fields.summary, at: commit.date, result: "applied",
      kinds: commit.kinds, ...(fields.rationale ? { rationale: fields.rationale } : {}), ...(fields.evaluation ? { evaluation: fields.evaluation } : {}),
      source: fields.trigger === "Harness 工程师" ? { kind: "harness-engineer" } : userSource(fields.session),
    });
  }
  for (const item of archived) {
    const { detail } = item;
    if (filter.agentId !== undefined && (detail.agent ?? BASE_AGENT_ID) !== filter.agentId) continue;
    entries.push({
      id: item.ref, ref: item.ref, ...(detail.agent ? { agentId: detail.agent } : {}), title: detail.purpose || item.name, at: item.date, result: detail.result === "已拒绝" ? "rejected" : "abandoned",
      kinds: item.kinds, ...(detail.rationale ? { rationale: detail.rationale } : {}), ...(detail.evaluation ? { evaluation: detail.evaluation } : {}),
      source: {
        ...(detail.trigger === "Harness 工程师" ? { kind: "harness-engineer" as const } : userSource(detail.session)),
        ...(detail.userReason ? { userReason: detail.userReason } : {}),
        ...(detail.abandonedReason ? { abandonedReason: detail.abandonedReason } : {}),
      },
    });
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function userSource(session: string | undefined): EvolutionHistoryEntry["source"] {
  return session && session !== HOST_SESSION ? { kind: "user", sessionId: session } : { kind: "user" };
}
