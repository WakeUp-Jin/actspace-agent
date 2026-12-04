import { expect, it } from "vitest";
import type { RuntimeSessionListItem } from "../runtime-v2";
import { paginateSessionSummaries } from "../session-list-page";

it("分页之前排除工程师会话，保留普通和分叉会话", () => {
  const item = (sessionId: string, extra: Partial<RuntimeSessionListItem> = {}): RuntimeSessionListItem => ({
    sessionId, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", workspaceRoot: "/repo",
    profileId: "test", agentForm: "agent", agentFormId: "actspace.main", agentMode: "agent", agentModeRevision: 0,
    accessState: "read-write", metadata: { title: sessionId, pinned: false, archived: false }, lineage: null, ...extra,
  });
  const result = paginateSessionSummaries({ items: [
    item("main"), item("fork", { lineage: { origin: "fork" } }),
    ...Array.from({ length: 15 }, (_, index) => item(`space-${index}`, { space: { spaceId: "spc_test", role: index === 0 ? "coordinator" : "worker" } })),
    ...Array.from({ length: 15 }, (_, index) => item(`engineer-${index}`, { harnessEngineer: { runId: "r" } })),
    item("child", { lineage: { origin: "delegation" } }),
    item("side", { lineage: { origin: "side-chat", parentSessionId: "main" } }),
  ], indexing: false, failed: 0 }, {});
  expect(result.items.map(session => session.id)).toEqual(["fork", "main"]);
  expect(result.items.find(session => session.id === "main")?.sideChatCount).toBe(1);
  expect(result.groups[0].hasMore).toBe(false);
});
