import { randomUUID } from "node:crypto";
import { stringParam } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields, isHandSession } from "./plugin.js";
import { checkedPage } from "../session-history.js";
import { sideChatParentId, isDelegatedSession } from "@actspace/shared/session-list-page";

export const sideChatPlugin = defineHostPlugin("sideChat", ({ add, options }) => {
  const app = options.application;
  add("sessions.openSideChat", async params => {
    fields(params, ["parentSessionId"]);
    const opened = await app.openSideChat(stringParam(params, "parentSessionId", 128), randomUUID());
    const session = checkedPage(await app.readSessionProjection({ sessionId: opened.snapshot.sessionId }));
    return { session, inheritedTurnCount: opened.inheritedTurnCount, runningTurnExcluded: opened.runningTurnExcluded };
  });
  add("sessions.listSideChats", async params => {
    fields(params, ["parentSessionId"]);
    const parent = stringParam(params, "parentSessionId", 128);
    const items = await app.listSessions();
    return items.filter(item => !item.metadata.archived && !isHandSession(options, item.sessionId) && sideChatParentId(item.lineage) === parent)
      .sort((a,b) => a.createdAt.localeCompare(b.createdAt)).map(item => {
        const agentRunCount = item.completedTurnCount ?? 0;
        return {
          ...(item.ownerAgentId ? { ownerAgentId: item.ownerAgentId } : {}),
          ...(item.space ? { space: item.space } : {}),
          id: item.sessionId,
          // 无标题时由面板按创建顺序编号，保留与主会话占位文案同名的手动标题。
          title: item.metadata.title ?? "",
          updatedAt: item.updatedAt,
          accessState: item.accessState,
          isChildSession: isDelegatedSession(item.lineage),
          ...(sideChatParentId(item.lineage) ? { sideChatParentId: sideChatParentId(item.lineage) } : {}),
          agentRunCount,
          agentForm: item.agentForm,
          agentMode: item.agentMode,
          agentModeRevision: item.agentModeRevision,
          workspaceRoot: item.workspaceRoot ?? undefined,
          ...(item.worktree ? { worktree: item.worktree } : {}),
          pinned: item.metadata.pinned,
          archived: item.metadata.archived,
        };
      });
  });
});
