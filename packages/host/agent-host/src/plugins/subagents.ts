import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { EMPTY_SUBAGENT_TREE, reduceSubagentTree, type SubagentTree } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, SESSION_PANELS, stringParam, type SessionPanelName, type SessionPanelResult } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields } from "./plugin.js";
import { stat } from "node:fs/promises";

export const subagentsPlugin = defineHostPlugin("subagents", ({ add, options }) => {
  const subagentTrees = new Map<string, { lastSeq: number; tree: SubagentTree }>();
  async function readPanel(sessionId: string, panel: SessionPanelName): Promise<SessionPanelResult> {
    const app = options.application;
    await app.inspectSession(sessionId);
    switch (panel) {
      case "subagents": {
        // Folded once per session, then only the events after the last one seen: the panel is re-read on every session change.
        const known = subagentTrees.get(sessionId) ?? { lastSeq: 0, tree: EMPTY_SUBAGENT_TREE };
        let batch = await app.inspectSessionEventsAfter(sessionId, known.lastSeq), tree = known.tree;
        // The journal got shorter than what was folded (a rewind): start over.
        if (batch.lastSeq < known.lastSeq) { tree = EMPTY_SUBAGENT_TREE; batch = await app.inspectSessionEventsAfter(sessionId, 0); }
        for (const event of batch.events) if (event.type.startsWith("subagent/") || event.type.startsWith("delegation/")) tree = reduceSubagentTree(tree, { type: event.type, time: event.time, data: event.data as RuntimeJsonValue });
        subagentTrees.delete(sessionId);
        subagentTrees.set(sessionId, { lastSeq: batch.lastSeq, tree });
        if (subagentTrees.size > 32) subagentTrees.delete(subagentTrees.keys().next().value as string);
        return { panel, sessionId, tree, runningCount: Object.values(tree.agents).filter(agent => agent.status === "running").length };
      }
      case "background-tasks": return { panel, sessionId, tasks: app.listBackgroundTasks(sessionId) };
      case "context": return { panel, sessionId, projection: await app.readContextProjection(sessionId) };
    }
  }
  add("sessions.panel", async (params) => {
    fields(params, ["sessionId", "panel"]);
    const sessionId = stringParam(params, "sessionId", 128), panel = stringParam(params, "panel", 32);
    if (!(SESSION_PANELS as readonly string[]).includes(panel)) throw new HostRequestError("Invalid panel");
    if (options.hand?.isHandSession(sessionId)) throw new HostError("NOT_FOUND", "Session not found");
    return readPanel(sessionId, panel as SessionPanelName);
  });

  add("sessions.interruptSubagent", async params => {
    fields(params, ["sessionId", "agentId"]);
    return options.application.interruptSubagent(stringParam(params, "sessionId", 128), stringParam(params, "agentId", 128));
  });
  add("sessions.subagentRecordPath", async params => {
    fields(params, ["sessionId", "agentId"]);
    const agentId = stringParam(params, "agentId", 128);
    const result = await readPanel(stringParam(params, "sessionId", 128), "subagents");
    const path = result.panel === "subagents" && result.tree.agents[agentId]?.transcriptPath;
    if (!path || !await stat(path).then(info => info.isFile(), () => false)) throw new HostError("NOT_FOUND", "Subagent record not found");
    return { path };
  });
});
