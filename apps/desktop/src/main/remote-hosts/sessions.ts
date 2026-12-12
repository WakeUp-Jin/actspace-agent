import { randomUUID } from "node:crypto";
import { DEFAULT_AGENT_ID, serverAgentId, type SessionListItem, type SessionListPageInput } from "@actspace/shared";
import { isDelegatedSession, sideChatParentId } from "@actspace/shared/session-list-page";
import type { RuntimeSessionProjectionInput, RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import type { HostConnection } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "../service";
import type { IpcRegistrar } from "../ipc/registry";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { sessionRef, remoteSessionKey } from "./session-router";
import { desktopRemoteObservation, desktopRemotePage } from "./projection";

function decorate(item: SessionListItem, host?: HostConnection): SessionListItem {
  if (!host) return item;
  const { hostId, name: hostName, state: connectionState } = host;
  return { ...item, hostId, hostName, connectionState, id: remoteSessionKey({ hostId, sessionId: item.id }),
    ownerAgentId: !item.ownerAgentId || item.ownerAgentId === DEFAULT_AGENT_ID ? serverAgentId(hostId) : item.ownerAgentId,
    ...(item.sideChatParentId ? { sideChatParentId: remoteSessionKey({ hostId, sessionId: item.sideChatParentId }) } : {}) };
}

function listItem(item: RuntimeSessionListItem): SessionListItem {
  return {
    id: item.sessionId, title: item.metadata.title ?? "New chat", updatedAt: item.updatedAt, ownerAgentId: item.ownerAgentId,
    accessState: item.accessState, isChildSession: isDelegatedSession(item.lineage), sideChatParentId: sideChatParentId(item.lineage) ?? undefined,
    agentRunCount: item.completedTurnCount ?? 0, agentForm: item.agentForm, agentMode: item.agentMode, agentModeRevision: item.agentModeRevision,
    workspaceRoot: item.workspaceRoot ?? undefined, worktree: item.worktree ?? undefined,
    pinned: item.metadata.pinned, archived: item.metadata.archived,
  };
}
function order(a: SessionListItem, b: SessionListItem) { return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id); }

export function registerSessions(ipc: IpcRegistrar, rpc: DesktopRpc) {
  async function observe(input: RuntimeSessionProjectionInput) {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return desktopRemoteObservation(hostId, await rpc.request("sessions.page", { ...input, sessionId }, hostId));
  }
  async function page(input: RuntimeSessionProjectionInput) { return desktopRemotePage("", await observe(input)); }
  async function update(id: string, patch: import("@actspace/shared/host-protocol").HostParams<"sessions.update">["patch"]) {
    const { hostId, sessionId } = sessionRef(id);
    return rpc.request("sessions.update", { sessionId, patch }, hostId);
  }
  ipc.handle(contract.sessions.list, async (input = {}) => {
    const hosts = await rpc.request("hosts.list", {});
    const lists = await Promise.all([undefined, ...hosts.filter(h => h.state === "connected")].map(async host => {
      const list = await rpc.request("sessions.list", {}, host?.hostId).catch(error => { if (!host) throw error; return []; });
      return list.filter(i => i.metadata.archived === !!input.archived && !isDelegatedSession(i.lineage) && !i.harnessEngineer && !i.space)
        .map(i => decorate(listItem(i), host));
    }));
    return lists.flat().sort(order);
  });
  ipc.handle(contract.sessions.listPage, async (input: SessionListPageInput = {}) => {
    const { hostId, after, ...filter } = input;
    const cursor = after && sessionRef(after);
    if (cursor && cursor.hostId !== (hostId ?? "")) throw new Error("会话游标与主机不匹配");
    const query = { ...filter, ...(cursor ? { after: cursor.sessionId } : {}) };
    if (!hostId && (filter.workspaceRoot !== undefined || cursor)) return rpc.request("sessions.browse", query);
    const hosts = (await rpc.request("hosts.list", {})).filter(h => h.state === "connected" && (!hostId || hostId === h.hostId));
    const parts = await Promise.all((hostId ? hosts : [undefined, ...hosts]).map(async host => {
      const result = await rpc.request("sessions.browse", query, host?.hostId).catch(error => {
        if (!host || hostId) throw error;
        return { items: [], groups: [], indexing: false, failed: 1 };
      });
      return { ...result, items: result.items.map(i => decorate(i, host)), groups: result.groups.map(g => host ? { ...g, hostId: host.hostId } : g) };
    }));
    return { items: parts.flatMap(p => p.items).sort(order), groups: parts.flatMap(p => p.groups),
      indexing: parts.some(p => p.indexing), failed: parts.reduce((sum, p) => sum + p.failed, 0) };
  });
  ipc.handle(contract.sessions.get, async input => {
    try { return await page(input); } catch (error) {
      if (error instanceof Error && /session not found/i.test(error.message)) return null;
      throw error;
    }
  });
  ipc.handle(contract.sessions.getPage, page);
  ipc.handle(contract.sessions.getProjectionSnapshot, page);
  ipc.handle(contract.sessions.getObservation, observe);
  ipc.handle(contract.sessions.getToolDetail, async ({ sessionId: id, callId }) => {
    const { hostId, sessionId } = sessionRef(id);
    const result = await rpc.request("sessions.tool", { sessionId, callId }, hostId);
    return { ...result, snapshot: { ...result.snapshot, sessionId: id }, journal: result.journal.map(e => ({ ...e, sessionId: id })) };
  });
  ipc.handle(contract.sessions.create, async (args) => {
    const { hostId = "", agentId, ...input } = args ?? {};
    const owner = !agentId || (hostId && agentId === serverAgentId(hostId)) ? DEFAULT_AGENT_ID : agentId;
    const result = await rpc.request("sessions.create", { ...input, agentId: owner }, hostId);
    return page({ sessionId: remoteSessionKey({ hostId, sessionId: result.sessionId }) });
  });
  ipc.handle(contract.sessions.fork, async input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    const boundary = input.turnId ? { turnId: input.turnId } : { boundarySeq: (await observe({ sessionId: input.sessionId })).snapshot.throughJournalSeq };
    const result = await rpc.request("sessions.fork", { sessionId, ...boundary, newSessionId: randomUUID() }, hostId);
    return page({ sessionId: remoteSessionKey({ hostId, sessionId: result.sessionId }) });
  });
  ipc.handle(contract.sessions.archive, async ({ sessionId, archived }) => { await update(sessionId, { archived }); return { ok: true }; });
  ipc.handle(contract.sessions.pin, async ({ sessionId, pinned }) => { await update(sessionId, { pinned }); return { ok: true }; });
  ipc.handle(contract.sessions.rename, async ({ sessionId, title }) => { await update(sessionId, { title }); return { ok: true }; });
  ipc.handle(contract.sessions.setPermissionMode, async ({ sessionId, mode }) => { await update(sessionId, { permissionMode: mode }); return { ok: true, mode }; });
  ipc.handle(contract.sessions.setAgentMode, async ({ sessionId, mode, expectedRevision }) => {
    const revision = expectedRevision ?? (await observe({ sessionId })).snapshot.agentModeRevision ?? 0;
    const result = await update(sessionId, { mode, expectedRevision: revision });
    return { ok: true, mode: result.agentMode, revision: result.agentModeRevision };
  });
  ipc.handle(contract.sessions.archiveMany, async input => {
    const groups = new Map<string, string[]>();
    for (const id of input.sessionIds) {
      const { hostId, sessionId } = sessionRef(id);
      if (!groups.has(hostId)) groups.set(hostId, []);
      groups.get(hostId)!.push(sessionId);
    }
    const results = await Promise.all([...groups].map(async ([hostId, sessionIds]) => {
      const result = await rpc.request("sessions.archiveMany", { sessionIds }, hostId);
      const key = (sessionId: string) => remoteSessionKey({ hostId, sessionId });
      return { ok: result.ok, archived: result.archivedSessionIds.map(key), failed: result.failedSessionIds.map(key) };
    }));
    return { ok: results.every(r => r.ok), archivedSessionIds: results.flatMap(r => r.archived), failedSessionIds: results.flatMap(r => r.failed) };
  });
  ipc.handle(contract.sessions.openSideChat, async input => {
    const { hostId, sessionId: parentSessionId } = sessionRef(input.parentSessionId);
    const result = await rpc.request("sessions.openSideChat", { parentSessionId }, hostId);
    return !hostId ? result : { ...result, session: await page({ sessionId: remoteSessionKey({ hostId, sessionId: result.session.sessionId }) }) };
  });
  ipc.handle(contract.sessions.listSideChats, async input => {
    const { hostId, sessionId: parentSessionId } = sessionRef(input.parentSessionId);
    const result = await rpc.request("sessions.listSideChats", { parentSessionId }, hostId);
    if (!hostId) return result;
    const host = (await rpc.request("hosts.list", {})).find(h => h.hostId === hostId);
    if (!host) throw new Error("主机已断开");
    return result.map(item => decorate(item, host));
  });
}
