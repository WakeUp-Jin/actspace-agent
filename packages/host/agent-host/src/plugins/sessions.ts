import { paginateSessionSummaries } from "@actspace/shared/session-list-page";
import { randomUUID } from "node:crypto";
import { HostError, HostRequestError, parseSessionSpaceMember, integerParam, isRecord, stringParam } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields, workspace } from "./plugin.js";
import { contextEstimateUsage, type ContextEstimateView } from "@actspace/shared";

export const sessionsPlugin = defineHostPlugin("sessions", ({ add, options, registry }) => {
  const { application: app, config, observations, approvals } = options;
function parseSpaceMember(value: unknown) {
  if (!isRecord(value)) throw new HostRequestError("Invalid Space member");
  fields(value, ["spaceId", "spaceName"]);
  return parseSessionSpaceMember(value);
}
function noModel(): HostError {
  return new HostError("FORBIDDEN", "NO_MODEL_CONFIGURED: this server has no model configured, so it only offers its tools. Run `actspace-agent model add` on the server to make it a full Agent.");
}
  /** 手会话是服务器内部的，不出现在会话列表里。 */
  function visible<T extends { readonly sessionId: string; readonly space?: unknown }>(items: readonly T[]): readonly T[] {
    const hand = options.hand;
    return items.filter(item => !item.space && !hand?.isHandSession(item.sessionId));
  }
  add("sessions.list", async (params) => {
    fields(params, []); return visible(await app.listSessions());
  });
  add("sessions.browse", async (params) => {
    fields(params, ["workspaceRoot", "pinned", "after", "search", "limit"]);
    if (params.search !== undefined && typeof params.search !== "string" ||
        params.limit !== undefined && integerParam(params, "limit", Number.MAX_SAFE_INTEGER) < 1) throw new HostRequestError("Invalid list filter");
    if (params.workspaceRoot !== undefined && typeof params.workspaceRoot !== "string" || params.pinned !== undefined && typeof params.pinned !== "boolean" || params.after !== undefined && typeof params.after !== "string") throw new HostRequestError("Invalid list cursor");
    if (options.contextHistory?.getSessionPage) return options.contextHistory.getSessionPage(params);
    const query = typeof params.search === "string" ? params.search.trim().toLowerCase() : "";
    const items = visible(await app.listSessions()).filter(item => !query || item.metadata.title?.toLowerCase().includes(query));
    const page = paginateSessionSummaries({ items, indexing: false, failed: 0 }, params);
    if (typeof params.limit === "number" && page.items.length > params.limit) {
      page.items.length = params.limit;
      page.nextCursor = page.items.at(-1)?.id;
    }
    return page;
  });
  add("sessions.observe", async (params, context) => {
    fields(params, ["sessionId"]); const sessionId = stringParam(params, "sessionId", 128);
    return observations.observe(sessionId, async () => ({ observation: await app.readSessionObservation({ sessionId, maxWindowEvents: 100, maxWindowBytes: 262144 }), tasks: (await app.taskCommand({ sessionId, op: "snapshot" })).snapshot, approvals: approvals.list(sessionId), output: options.output.describe(sessionId) }), context, { output: snapshot => snapshot.output, release: options.retainSession?.(sessionId) });
  });
  add("sessions.unobserve", async (params, context) => {
    fields(params, ["subscriptionId"]); observations.unobserve(stringParam(params, "subscriptionId", 128), context.connectionId); return null;
  });
  add("sessions.create", async (params, context) => {
    fields(params, ["sessionId", "workspaceId", "workspaceRoot", "agentForm", "agentMode", "title", "branch", "runLocation", "agentId", "spaceMember"]);
    if (params.workspaceId !== undefined && params.workspaceRoot !== undefined && config.workspaces.some(item => item.id === params.workspaceId && item.path !== params.workspaceRoot)) throw new HostRequestError("Unexpected workspaceRoot");
    if (params.title !== undefined && (typeof params.title !== "string" || params.title.length > 160)) throw new HostRequestError("Invalid title");
    if (params.runLocation !== undefined && params.runLocation !== "this_mac" && params.runLocation !== "worktree") throw new HostRequestError("Invalid execution location");
    if (params.agentMode !== undefined && params.agentMode !== "chat" && params.agentMode !== "plan" && params.agentMode !== "agent") throw new HostRequestError("Invalid agentMode");
    if (config.defaultModel === undefined && params.agentId === undefined) throw noModel();
    if (params.agentForm !== undefined && params.agentForm !== "agent" && params.agentForm !== "chat") throw new HostRequestError("Invalid agent form");
    // 未指定实例时交给应用选择默认归属。显式指定的实例必须通过名册检查。
    let ownership: { readonly agentId?: string; readonly space?: { readonly spaceId: string; readonly role: "worker" } } | undefined;
    const member = params.spaceMember === undefined ? undefined : parseSpaceMember(params.spaceMember);
    if (member && (!options.desk || !options.spaceMembers)) throw new HostRequestError("This Host cannot serve Space members");
    if (params.agentId !== undefined) {
      const agentId = stringParam(params, "agentId", 128);
      if (!options.agents) throw new HostError("NOT_FOUND", member ? "A Space member cannot also name an Agent when this Host has no Agent roster" : `Agent ${agentId} cannot be used: this Host has no Agent roster`);
      const refused = await options.agents.refuseNewSession(agentId);
      if (refused !== null) throw new HostError("NOT_FOUND", refused);
      if (member || config.defaultModel === undefined) {
        const result=await registry.resolve("agents.get")({agentId},context);
        const record=isRecord(result) && result.ok===true ? result.value : null;
        if (!member) {
          if (!isRecord(record) || record.id !== agentId || record.runnable !== true || record.server || record.origin === "server") throw noModel();
        } else if(!isRecord(record) || record.id!==agentId || record.scope!=="global" || record.runnable!==true || record.engine || record.server || record.origin==="server")
          throw new HostError("FORBIDDEN","This Agent cannot be invited to a Space");
      }
      ownership = { agentId };
    }
    if (member) ownership = { ...ownership, space: { spaceId: member.spaceId, role: "worker" } };
    const workspaceId = params.workspaceId === undefined ? undefined : stringParam(params, "workspaceId", 128);
    const workspaceRoot = params.workspaceRoot === undefined ? undefined : stringParam(params, "workspaceRoot");
    const branch = params.branch === undefined ? undefined : stringParam(params, "branch", 256);
    const sessionId = params.sessionId === undefined ? randomUUID() : stringParam(params, "sessionId", 128);
    const prepared = await workspace(options).prepare({ workspaceId, workspaceRoot, branch, runLocation: params.runLocation });
    const root = prepared.workspaceRoot;
    let result;
    try { result = await app.createMainSession(sessionId, root, params.agentForm ?? "agent", prepared.worktree, undefined, ownership); }
    catch (error) { await prepared.rollback(); throw error; }
    if (member) await options.spaceMembers!.record(result.sessionId, member);
    if (params.title?.trim()) result = await app.updateSessionMetadata(sessionId, { title: params.title.trim() });
    if (params.agentMode && params.agentMode !== result.agentMode) result = await app.updateSessionAgentMode(sessionId, params.agentMode);
    const permission = options.defaultPermissionMode?.();
    if (permission && params.agentForm !== "chat" && permission !== result.permissionMode) result = await app.updateSessionPermissionMode(sessionId, permission);
    observations.publish("host", { kind: "sessions-changed" }); return result;
  });
  add("sessions.fork", async (params) => {
    // 整个会话按 Journal 位置分叉；从助手回复分叉则给 turnId，由 Host 解析成该轮结束的边界。
    fields(params, ["sessionId", "boundarySeq", "turnId", "newSessionId"]);
    if ((params.boundarySeq === undefined) === (params.turnId === undefined)) throw new HostRequestError("sessions.fork needs exactly one of boundarySeq or turnId");
    const boundary = params.turnId !== undefined ? { turnId: stringParam(params, "turnId", 128) } : integerParam(params, "boundarySeq", Number.MAX_SAFE_INTEGER);
    return app.forkMainSession(stringParam(params, "sessionId", 128), boundary, stringParam(params, "newSessionId", 128));
  });
  add("sessions.revokeGrant", async (params) => {
    fields(params, ["sessionId", "grantId"]);
    const sessionId = stringParam(params, "sessionId", 128);
    await app.revokeSessionGrant(sessionId, stringParam(params, "grantId", 128));
    observations.publish(sessionId, { kind: "session-changed" });
    return { ok: true };
  });
  add("sessions.tool", async (params) => {
    fields(params, ["sessionId", "callId"]); return app.browseToolDetail(stringParam(params, "sessionId", 128), stringParam(params, "callId", 128));
  });
  add("sessions.page", async (params) => {
    fields(params, ["sessionId", "beforeSeq", "afterSeq", "includeToolDetails", "maxWindowEvents", "maxWindowBytes"]);
    const { afterSeq, includeToolDetails } = params;
    if (afterSeq !== undefined && (typeof afterSeq !== "number" || !Number.isSafeInteger(afterSeq) || afterSeq < -1)) throw new HostRequestError("Invalid afterSeq");
    if (includeToolDetails !== undefined && typeof includeToolDetails !== "boolean") throw new HostRequestError("Invalid includeToolDetails");
    function limit(name: string, max: number) {
      if (params[name] === undefined) return max;
      const value = integerParam(params, name, Number.MAX_SAFE_INTEGER);
      if (!value) throw new HostRequestError("Invalid window size");
      return Math.min(max, value);
    }
    return app.readSessionObservation({
      sessionId: stringParam(params, "sessionId", 128),
      ...(params.beforeSeq === undefined ? {} : { beforeSeq: integerParam(params, "beforeSeq", Number.MAX_SAFE_INTEGER) }),
      ...(afterSeq === undefined ? {} : { afterSeq }),
      ...(includeToolDetails === undefined ? {} : { includeToolDetails }),
      maxWindowEvents: limit("maxWindowEvents", 100), maxWindowBytes: limit("maxWindowBytes", 262144),
    });
  });
  add("sessions.update", async (params) => {
    fields(params, ["sessionId", "patch"]); const sessionId = stringParam(params, "sessionId", 128);
    if (!isRecord(params.patch)) throw new HostRequestError("Invalid session patch");
    const patch = params.patch; fields(patch, ["title", "pinned", "archived", "mode", "expectedRevision", "permissionMode"]);
    if (patch.expectedRevision !== undefined && patch.mode === undefined) throw new HostRequestError("Only mode changes accept expectedRevision");
    const modeChange = patch.mode !== undefined || patch.permissionMode !== undefined;
    if (modeChange && Object.keys(patch).some(key => !["mode", "permissionMode", "expectedRevision"].includes(key))) throw new HostRequestError("Separate mode and metadata changes");
    if (patch.mode !== undefined) {
      if (patch.permissionMode !== undefined || (patch.mode !== "chat" && patch.mode !== "plan" && patch.mode !== "agent")) throw new HostRequestError("Invalid mode change");
      return app.updateSessionAgentMode(sessionId, patch.mode, integerParam(patch, "expectedRevision", Number.MAX_SAFE_INTEGER));
    }
    if (patch.permissionMode !== undefined) {
      if (patch.permissionMode !== "default" && patch.permissionMode !== "full-access" && patch.permissionMode !== "auto-review") throw new HostRequestError("Invalid permission mode");
      return app.updateSessionPermissionMode(sessionId, patch.permissionMode);
    }
    if (patch.title !== undefined && patch.title !== null && (typeof patch.title !== "string" || patch.title.length > 160)) throw new HostRequestError("Invalid title");
    const { title, pinned, archived } = patch;
    if (pinned !== undefined && typeof pinned !== "boolean") throw new HostRequestError("Invalid pinned");
    if (archived !== undefined && typeof archived !== "boolean") throw new HostRequestError("Invalid archived");
    return app.updateSessionMetadata(sessionId, {
      ...(title !== undefined ? { title } : {}),
      ...(pinned !== undefined ? { pinned } : {}),
      ...(archived !== undefined ? { archived } : {}),
    });
  });
  add("sessions.output", async (params, context) => {
    fields(params, ["sessionId", "runId", "afterRevision"]); const page = options.output.page(stringParam(params, "sessionId", 128), stringParam(params, "runId", 128), integerParam(params, "afterRevision", Number.MAX_SAFE_INTEGER));
    observations.outputSent(stringParam(params, "sessionId", 128), page, context); return page;
  });

  add("sessions.archiveMany", async params => {
    fields(params, ["sessionIds"]);
    if (!Array.isArray(params.sessionIds)) throw new HostRequestError("Invalid sessionIds");
    const ids = new Set(params.sessionIds.map(sessionId => stringParam({ sessionId }, "sessionId", 128)));
    const archivedSessionIds: string[] = [], failedSessionIds: string[] = [];
    for (const sessionId of ids) {
      try {
        await app.updateSessionMetadata(sessionId, { archived: true });
        archivedSessionIds.push(sessionId);
      } catch { failedSessionIds.push(sessionId); }
    }
    if (archivedSessionIds.length) observations.publish("host", { kind: "sessions-changed" });
    return { ok: failedSessionIds.length === 0, archivedSessionIds, failedSessionIds };
  });
  add("sessions.setWorkspace", async params => {
    fields(params, ["sessionId", "workspaceId", "workspaceRoot"]);
    const id = stringParam(params, "sessionId", 128);
    const snapshot = await app.inspectSession(id);
    const prepared = await workspace(options).prepare({
      workspaceId: params.workspaceId === undefined ? undefined : stringParam(params, "workspaceId", 128),
      workspaceRoot: params.workspaceRoot === undefined ? undefined : stringParam(params, "workspaceRoot", 4096),
    });
    if (prepared.workspaceRoot !== snapshot.workspaceRoot) await app.updateSessionWorkspace(id, prepared.workspaceRoot);
    return { ok: true };
  });
  add("sessions.getPreview", async params => {
    fields(params, ["sessionId"]);
    const sessionId = stringParam(params, "sessionId", 128);
    try {
      const snapshot = await app.inspectSession(sessionId);
      const estimate = await app.readSessionProjectionValue(sessionId, "contextEstimate") as ContextEstimateView | undefined;
      return { sessionId, workspaceRoot: snapshot.workspaceRoot ?? config.workspaces[0]?.path ?? "",
        contextSnapshot: estimate ? contextEstimateUsage(estimate, snapshot) : null };
    } catch { return null; }
  });
});
