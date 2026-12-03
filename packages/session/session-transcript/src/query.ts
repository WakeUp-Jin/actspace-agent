import { SpaceServiceError } from "@actspace/shared";
import type { RuntimeJsonValue, RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { transcriptPath } from "./paths.js";
import { PLUGIN_ID } from "./prompt.js";
import { HISTORY_TOOL_DESCRIPTION } from "./texts.js";

export type AgentHistoryQuery = {
  readonly query?: string;
  readonly updatedAfter?: string;
  readonly updatedBefore?: string;
  readonly after?: string;
  readonly limit?: number;
};
export type AgentHistoryEntry = { readonly sessionId: string; readonly title: string; readonly updatedAt: string; readonly transcriptPath: string;
  readonly ownerAgentId: string; readonly space?: RuntimeSessionListItem["space"] };
export type AgentHistoryPage = { readonly items: readonly AgentHistoryEntry[]; readonly nextCursor?: string };
export type AgentHistorySessions = {
  listByAgent(agentId: string, input: { readonly after?: string; readonly limit: number }): Promise<{ readonly items: readonly RuntimeSessionListItem[]; readonly nextCursor?: string }>;
};

/** Explicit metadata query: at most 5 pages of 100 summaries, never reads Journals or transcript bodies. */
export async function queryAgentHistory(dataRoot: string, sessions: AgentHistorySessions, agentId: string, query: AgentHistoryQuery = {}): Promise<AgentHistoryPage> {
  const limit = query.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new SpaceServiceError("INVALID_ARGUMENT", "History limit must be between 1 and 100.");
  for (const date of [query.updatedAfter, query.updatedBefore]) if (date !== undefined && !Number.isFinite(Date.parse(date))) throw new SpaceServiceError("INVALID_ARGUMENT", "History time must be an ISO timestamp.");
  const keywords = query.query?.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean) ?? [];
  const items: AgentHistoryEntry[] = [];
  let after = query.after;
  for (let scanned = 0; scanned < 5; scanned++) {
    const page = await sessions.listByAgent(agentId, { after, limit: 100 });
    for (let index = 0; index < page.items.length; index++) {
      const item = page.items[index];
      if (item.ownerAgentId !== agentId) continue;
      if (query.updatedAfter && Date.parse(item.updatedAt) <= Date.parse(query.updatedAfter)) continue;
      if (query.updatedBefore && Date.parse(item.updatedAt) >= Date.parse(query.updatedBefore)) continue;
      if (!keywords.every(word => (item.metadata.title ?? "").toLocaleLowerCase().includes(word))) continue;
      items.push({ sessionId: item.sessionId, title: item.metadata.title ?? "", updatedAt: item.updatedAt, transcriptPath: transcriptPath(dataRoot, item.sessionId), ownerAgentId: agentId,
        ...(item.space ? { space: item.space } : {}) });
      if (items.length === limit) return { items, ...(index < page.items.length - 1 || page.nextCursor ? { nextCursor: item.sessionId } : {}) };
    }
    if (!page.nextCursor) return { items };
    if (page.nextCursor === after) throw new Error("Agent history query did not advance its cursor.");
    after = page.nextCursor;
  }
  return { items, ...(after ? { nextCursor: after } : {}) };
}

/** Harness registration adapter. Host transcript service owns the query; callers supply the authenticated session id. */
export const AGENT_HISTORY_TOOL = {
  abiVersion: 2, pluginId: PLUGIN_ID, name: "session_history", definitionVersion: 1, description: HISTORY_TOOL_DESCRIPTION,
  inputSchema: { type: "object", properties: { query: { type: "string" }, updatedAfter: { type: "string" }, updatedBefore: { type: "string" },
    after: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } }, additionalProperties: false },
  effects: [], modes: ["plan", "agent"], concurrency: "read-only", sensitiveArgumentPaths: [], resultSchemaVersion: 1,
} as const;

export function createAgentHistoryExecutor(service: { queryOwnSessions(sessionId: string, query?: AgentHistoryQuery): Promise<AgentHistoryPage> }) {
  return { concurrencySafe: true, async execute(args: Readonly<Record<string, RuntimeJsonValue>>, context: { readonly sessionId: string }) {
    try {
      for (const key of ["query", "updatedAfter", "updatedBefore", "after"] as const) if (args[key] !== undefined && typeof args[key] !== "string") throw new SpaceServiceError("INVALID_ARGUMENT", `${key} must be a string.`);
      if (args.limit !== undefined && typeof args.limit !== "number") throw new SpaceServiceError("INVALID_ARGUMENT", "limit must be an integer.");
      const page = await service.queryOwnSessions(context.sessionId, args as AgentHistoryQuery);
      return { status: "completed" as const, summary: `${page.items.length} session records`, modelOutput: [{ type: "text" as const, text: JSON.stringify(page) }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { status: "failed" as const, summary: message, modelOutput: [{ type: "text" as const, text: message }],
        failure: { code: error instanceof SpaceServiceError ? error.code : "HISTORY_QUERY_FAILED", message, retryable: false } };
    }
  } };
}
