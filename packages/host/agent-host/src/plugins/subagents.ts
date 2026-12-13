import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { EMPTY_SUBAGENT_TREE, reduceSubagentTree, type SubagentTree, type SubagentView } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, isRecord, SESSION_PANELS, stringParam, type SessionChildFacts, type SessionPanelName, type SessionPanelResult } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields, isHandSession } from "./plugin.js";
import { stat } from "node:fs/promises";

export const subagentsPlugin = defineHostPlugin("subagents", ({ add, options }) => {
  const subagentTrees = new Map<string, { lastSeq: number; tree: SubagentTree }>();
  // The immutable row changes on every activation and rewind. Settled facts expire with that row.
  const settled = new WeakMap<SubagentView, SessionChildFacts>();
  async function childFacts(parent: string, child: SubagentView): Promise<SessionChildFacts> {
    const cached = settled.get(child);
    if (cached) return cached;
    const id = child.agentId, running = child.status === "running";
    const live = running ? options.output?.childActivity(parent, id) : undefined;
    const activation = child.activations.at(-1);
    let model = live?.model ?? activation?.model;
    // Share a single snapshot load with the header index. A child may not exist yet or be unreadable.
    const [snapshot, header] = await Promise.all([
      options.application.inspectSession(id).catch(() => undefined),
      model ? undefined : options.application.latestSessionEvent(id, "request/header").catch(() => undefined),
    ]);
    if (!model && isRecord(header?.data) && typeof header.data.model === "string") model = header.data.model;
    model ||= snapshot?.modelSelection?.model;
    const totalTokens = snapshot?.usage?.totalTokens;
    const facts = {
      ...(model?.trim() ? { model } : {}),
      ...(totalTokens !== undefined && Number.isSafeInteger(totalTokens) && totalTokens >= 0 ? { totalTokens } : {}),
      ...(live?.activity ? { activity: live.activity } : {}),
    };
    if (!running && snapshot) settled.set(child, facts);
    return facts;
  }
  async function readPanel(sessionId: string, panel: SessionPanelName, includeFacts = true): Promise<SessionPanelResult> {
    if (isHandSession(options, sessionId)) throw new HostError("NOT_FOUND", "Session not found");
    const app = options.application;
    await app.inspectSession(sessionId);
    switch (panel) {
      case "subagents": {
        // Folded once per session, then only the events after the last one seen: the panel is re-read on every session change.
        const known = subagentTrees.get(sessionId) ?? { lastSeq: 0, tree: EMPTY_SUBAGENT_TREE };
        let batch = await app.inspectSessionEventsAfter(sessionId, known.lastSeq, "subagents"), tree = known.tree;
        // The journal got shorter than what was folded (a rewind): start over.
        if (batch.lastSeq < known.lastSeq) { tree = EMPTY_SUBAGENT_TREE; batch = await app.inspectSessionEventsAfter(sessionId, 0, "subagents"); }
        for (const event of batch.events) if (event.type.startsWith("subagent/") || event.type.startsWith("delegation/")) tree = reduceSubagentTree(tree, { type: event.type, time: event.time, data: event.data as RuntimeJsonValue });
        subagentTrees.delete(sessionId);
        subagentTrees.set(sessionId, { lastSeq: batch.lastSeq, tree });
        if (subagentTrees.size > 32) subagentTrees.delete(subagentTrees.keys().next().value as string);
        // Work follows the displayed children and new tree events, independent of conversation length.
        const children = Object.values(tree.agents);
        const facts: Record<string, SessionChildFacts> = Object.create(null);
        if (includeFacts) for (let i = 0; i < children.length; i += 8) {
          await Promise.all(children.slice(i, i + 8).map(async child => {
            const row = await childFacts(sessionId, child);
            if (row.model || row.activity || row.totalTokens !== undefined) facts[child.agentId] = row;
          }));
        }
        return { panel, sessionId, tree, runningCount: children.filter(agent => agent.status === "running").length,
          ...(Object.keys(facts).length ? { childFacts: facts } : {}) };
      }
      case "background-tasks": return { panel, sessionId, tasks: app.listBackgroundTasks(sessionId) };
      case "context": return { panel, sessionId, projection: await app.readContextProjection(sessionId) };
    }
  }
  add("sessions.panel", async (params) => {
    fields(params, ["sessionId", "panel"]);
    const sessionId = stringParam(params, "sessionId", 128), panel = stringParam(params, "panel", 32);
    if (!(SESSION_PANELS as readonly string[]).includes(panel)) throw new HostRequestError("Invalid panel");
    return readPanel(sessionId, panel as SessionPanelName);
  });

  add("sessions.interruptSubagent", async params => {
    fields(params, ["sessionId", "agentId"]);
    return options.application.interruptSubagent(stringParam(params, "sessionId", 128), stringParam(params, "agentId", 128));
  });
  add("sessions.subagentRecordPath", async params => {
    fields(params, ["sessionId", "agentId"]);
    const agentId = stringParam(params, "agentId", 128);
    const result = await readPanel(stringParam(params, "sessionId", 128), "subagents", false);
    const path = result.panel === "subagents" && result.tree.agents[agentId]?.transcriptPath;
    if (!path || !await stat(path).then(info => info.isFile(), () => false)) throw new HostError("NOT_FOUND", "Subagent record not found");
    return { path };
  });
});
