import { randomUUID } from "node:crypto";
import { DEFAULT_AGENT_ID, SESSION_TITLE_PLACEHOLDER, serverAgentAddress, serverAgentId, type SessionListItem, type SessionListPageInput } from "@actspace/shared";
import { isDelegatedSession, sideChatParentId } from "@actspace/shared/session-list-page";
import type { RuntimeSessionProjectionInput, RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { isRecord, type HostConnection } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "../service";
import type { IpcRegistrar } from "../ipc/registry";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { sessionRef, remoteSessionKey } from "./session-router";
import { desktopRemoteObservation, desktopRemotePage, fullConversation } from "./projection";
import { displayCall } from "./hand-presentation";
import type { RemoteSessionCache } from "./session-cache";

export function missingSession(error: unknown) {
  return isRecord(error) && error.kind === "NOT_FOUND" && error.message === "Session not found";
}

function decorate(item: SessionListItem, host?: HostConnection): SessionListItem {
  if (!host) return item;
  const { hostId, name: hostName, state: connectionState } = host;
  return { ...item, hostId, hostName, connectionState, id: remoteSessionKey({ hostId, sessionId: item.id }),
    ownerAgentId: serverAgentId(hostId, item.ownerAgentId || DEFAULT_AGENT_ID),
    ...(item.sideChatParentId ? { sideChatParentId: remoteSessionKey({ hostId, sessionId: item.sideChatParentId }) } : {}) };
}

function listItem(item: RuntimeSessionListItem): SessionListItem {
  return {
    id: item.sessionId, title: item.metadata.title ?? SESSION_TITLE_PLACEHOLDER, updatedAt: item.updatedAt, ownerAgentId: item.ownerAgentId,
    accessState: item.accessState, isChildSession: isDelegatedSession(item.lineage), sideChatParentId: sideChatParentId(item.lineage) ?? undefined,
    agentRunCount: item.completedTurnCount ?? 0, agentForm: item.agentForm, agentMode: item.agentMode, agentModeRevision: item.agentModeRevision,
    workspaceRoot: item.workspaceRoot ?? undefined, worktree: item.worktree ?? undefined,
    pinned: item.metadata.pinned, archived: item.metadata.archived,
  };
}
function order(a: SessionListItem, b: SessionListItem) { return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id); }

export function registerSessions(ipc: IpcRegistrar, rpc: DesktopRpc, cache: RemoteSessionCache) {
  async function observe(input: RuntimeSessionProjectionInput) {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return desktopRemoteObservation(hostId, await cache.read("sessions.page", { ...input, sessionId }, hostId));
  }
  async function page(input: RuntimeSessionProjectionInput) { return desktopRemotePage("", await observe(input)); }
  async function update(id: string, patch: import("@actspace/shared/host-protocol").HostParams<"sessions.update">["patch"]) {
    const { hostId, sessionId } = sessionRef(id);
    return cache.track(hostId, rpc.request("sessions.update", { sessionId, patch }, hostId), result => result);
  }
  ipc.handle(contract.sessions.list, async (input = {}) => {
    const hosts = await rpc.request("hosts.list", {});
    const lists = await Promise.all([undefined, ...hosts].map(async host => {
      const list = await cache.read("sessions.list", {}, host?.hostId ?? "", host).catch(error => { if (!host) throw error; return []; });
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
    if (!hostId && (filter.search !== undefined || filter.workspaceRoot !== undefined || cursor)) return rpc.request("sessions.browse", query);
    const hosts = await rpc.request("hosts.list", {});
    async function remote(host: HostConnection) {
      const result = await cache.read("sessions.browse", query, host.hostId, host);
      return { ...result, items: result.items.map(i => decorate(i, host)), groups: result.groups.map(g => ({ ...g, hostId: host.hostId })),
        ...(result.nextCursor ? { nextCursor: remoteSessionKey({ hostId: host.hostId, sessionId: result.nextCursor }) } : {}) };
    }
    if (hostId) {
      const host = hosts.find(h => h.hostId === hostId);
      if (!host) throw new Error("主机已移除");
      return remote(host);
    }
    const parts = await Promise.all([rpc.request("sessions.browse", query), ...hosts.map(host =>
      remote(host).catch(() => ({ items: [], groups: [], indexing: false, failed: host.state === "connected" ? 1 : 0 })))]);
    return { ...parts[0], items: parts.flatMap(p => p.items).sort(order), groups: parts.flatMap(p => p.groups),
      indexing: parts.some(p => p.indexing), failed: parts.reduce((sum, p) => sum + p.failed, 0) };
  });
  ipc.handle(contract.sessions.get, async input => {
    try {
      const value = await fullConversation(beforeSeq => observe(beforeSeq === undefined ? input : { ...input, beforeSeq }));
      return desktopRemotePage("", value);
    } catch (error) {
      if (missingSession(error)) return null;
      throw error;
    }
  });
  ipc.handle(contract.sessions.getPage, page);
  ipc.handle(contract.sessions.getProjectionSnapshot, page);
  ipc.handle(contract.sessions.getObservation, observe);
  ipc.handle(contract.sessions.getToolDetail, async ({ sessionId: id, callId }) => {
    const { hostId, sessionId } = sessionRef(id);
    const result = await cache.track(hostId, rpc.request("sessions.tool", { sessionId, callId }, hostId), detail => detail.snapshot);
    return { ...result, snapshot: { ...result.snapshot, sessionId: id }, journal: result.journal.map(e => ({ ...displayCall(e), sessionId: id })) };
  });
  ipc.handle(contract.sessions.create, async (args) => {
    const { hostId = "", agentId, ...input } = args ?? {};
    const address = agentId ? serverAgentAddress(agentId) : null;
    if (address && address.hostId !== hostId) throw new Error("实例与目标服务不匹配");
    const owner = address?.agentId ?? agentId ?? DEFAULT_AGENT_ID;
    const result = await cache.track(hostId, rpc.request("sessions.create", { ...input, agentId: owner }, hostId), created => created);
    return page({ sessionId: remoteSessionKey({ hostId, sessionId: result.sessionId }) });
  });
  ipc.handle(contract.sessions.fork, async input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    const boundary = input.turnId ? { turnId: input.turnId } : { boundarySeq: (await cache.track(hostId,
      rpc.request("sessions.page", { sessionId }, hostId), value => value.snapshot)).snapshot.throughJournalSeq };
    const result = await cache.track(hostId, rpc.request("sessions.fork", { sessionId, ...boundary, newSessionId: randomUUID() }, hostId), fork => fork);
    return page({ sessionId: remoteSessionKey({ hostId, sessionId: result.sessionId }) });
  });
  ipc.handle(contract.sessions.archive, async ({ sessionId, archived }) => { await update(sessionId, { archived }); return { ok: true }; });
  ipc.handle(contract.sessions.pin, async ({ sessionId, pinned }) => { await update(sessionId, { pinned }); return { ok: true }; });
  ipc.handle(contract.sessions.rename, async ({ sessionId, title }) => { await update(sessionId, { title }); return { ok: true }; });
  ipc.handle(contract.sessions.setPermissionMode, async ({ sessionId, mode }) => { await update(sessionId, { permissionMode: mode }); return { ok: true, mode }; });
  ipc.handle(contract.sessions.setAgentMode, async ({ sessionId, mode, expectedRevision }) => {
    const ref = sessionRef(sessionId);
    const revision = expectedRevision ?? (await cache.track(ref.hostId,
      rpc.request("sessions.page", { sessionId: ref.sessionId }, ref.hostId), value => value.snapshot)).snapshot.agentModeRevision ?? 0;
    try {
      const result = await update(sessionId, { mode, expectedRevision: revision });
      return { ok: true, mode: result.agentMode, revision: result.agentModeRevision };
    } catch (error) {
      if (isRecord(error) && error.kind === "CONFLICT" && typeof error.message === "string" &&
          ["AGENT_MODE_CONFLICT", "SESSION_BUSY", "WORKSPACE_REQUIRED", "AGENT_MODE_RECOVERY_REQUIRED"].includes(error.message))
        return { ok: false, error: error.message };
      throw error;
    }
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
    const result = await cache.track(hostId, rpc.request("sessions.openSideChat", { parentSessionId }, hostId), chat => chat.session.snapshot);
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
