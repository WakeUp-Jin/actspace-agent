import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { choice, check, install, spaceCall as call, type Registry } from "@actspace/host-methods";
import { assembleSpaceStats, SpaceServiceError, type BoardSnapshot, type SpaceUsageStats } from "@actspace/shared";
import type { SpaceManager } from "./service.js";
import { isSpacePanelInput, type SpacePanelMethod } from "@actspace/shared/host-protocol";

function panel<T>(method: SpacePanelMethod, input: unknown, run: () => T | Promise<T>) {
  return call(() => {
    if (!isSpacePanelInput(method, input)) throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid Space panel input");
    return run();
  });
}

export function registerSpace(registry: Registry, space: SpaceManager, board: { read(id: string): Promise<BoardSnapshot> },
  query: (id: string) => Promise<SpaceUsageStats>) {
  const watches = new Map<string, () => void>();
  const remove = install(registry, on => {
    const id = { spaceId: "s" } as const;
    const member = { ...id, agentId: "s" } as const;
    on("spaces.list", {}, () => call(() => space.list()));
    on("spaces.get", id, p => call(() => space.get(p.spaceId)));
    const model = (value: unknown) => value === null || check(value, { model: "s", thinking: "nullable", "connectionId?": "s" });
    on("spaces.create", { name: "s", "instructions?": "text", "workDir?": "s", "avatar?": "n",
      "memberAgentIds?": v => Array.isArray(v) && v.every(id => typeof id === "string" && id.length > 0), "coordinatorModel?": model }, p => call(() => space.create(p)));
    on("spaces.update", { ...id, patch: v => check(v, { "name?": "s", "workDir?": "nullable", "avatar?": "n",
      "coordinatorModel?": model, "instructions?": "text", "memberPermission?": choice("default", "auto-review", "full-access") }) }, p => call(() => space.update(p.spaceId, p.patch)));
    on("spaces.addMember", member, p => call(() => space.addMember(p.spaceId, { addedBy: "user", agentId: p.agentId })));
    on("spaces.removeMember", member, p => call(() => space.removeMember(p.spaceId, p.agentId)));
    on("spaces.setServerMode", { ...member, mode: choice("agent", "hand") }, p => call(() => space.setServerMode(p.spaceId, p.agentId, p.mode)));
    on("spaces.previewArchive", id, p => call(() => space.previewArchive(p.spaceId)));
    on("spaces.archive", id, p => call(() => space.archive(p.spaceId)));
    on("spaces.restore", id, p => call(() => space.restore(p.spaceId)));
    on("spaces.previewDelete", id, p => call(() => space.previewDelete(p.spaceId)));
    on("spaces.delete", id, p => call(async () => {
      await space.delete(p.spaceId);
      for (const [key, stop] of watches) if (key.endsWith("/" + p.spaceId)) stop();
    }));
    on("spaces.messages", { ...id, "before?": "n", "limit?": "n" }, p => call(() => space.messages(p.spaceId, { before: p.before, limit: p.limit })));
    on("spaces.library", id, p => call(() => space.library(p.spaceId)));
    on("spaces.stats", id, p => call(async () => {
      const detail = await space.get(p.spaceId);
      if (!detail) throw new SpaceServiceError("NOT_FOUND", "Space 不存在。");
      const [usage, messages, snapshot] = await Promise.all([query(p.spaceId), space.messageStats(p.spaceId), board.read(p.spaceId)]);
      return assembleSpaceStats({ detail, usage, messages, tasks: snapshot.tasks });
    }));
    on("spaces.libraryFilePath", { ...id, path: "s" }, p => call(async () => {
      if (!isAbsolute(p.path) || !(await space.library(p.spaceId)).some(file => file.path === p.path))
        throw new SpaceServiceError("NOT_FOUND", "库里没有这个文件。");
      const file = await lstat(p.path).catch(() => undefined);
      if (!file || !(file.isFile() || file.isSymbolicLink())) throw new SpaceServiceError("NOT_FOUND", "文件已不存在。");
      return { path: p.path };
    }));
    on("spaces.markViewed", { ...id, viewId: "s" }, p => panel("spaces.markViewed", p, () => space.markViewed(p.spaceId, p.viewId)));
    on("spaces.sendMember", { ...member, input: "s", requestId: "s" },
      p => panel("spaces.sendMember", p, () => space.sendMember(p.spaceId, p.agentId, p.input, p.requestId)));
    on("spaces.stopMember", { ...member, "callId?": "s" }, p => panel("spaces.stopMember", p, () => space.stopMember(p.spaceId, p.agentId, p.callId)));
    on("spaces.setMemberPermission", { ...member, permissionMode: choice("default", "auto-review", "full-access"), version: "n" },
      p => panel("spaces.setMemberPermission", p, () => space.setMemberPermission(p.spaceId, p.agentId, p.permissionMode, p.version)));
    on("spaces.dismissKeep", member, p => call(() => space.dismissKeep(p.spaceId, p.agentId)));
    on("spaces.board", id, p => call(() => board.read(p.spaceId)));
    function observe(key: string, subscribe: () => () => void, caller: import("@actspace/host-methods").Caller) {
      if (watches.has(key)) return;
      const unsubscribe = subscribe();
      const stop = () => { if (watches.get(key) === stop) { watches.delete(key); unsubscribe(); } };
      watches.set(key, stop);
      caller.onClose(stop);
      return stop;
    }
    on("spaces.watchList", { enabled: "b" }, (p, caller) => call(async () => {
      const key = caller.connectionId + "/";
      if (!p.enabled) { watches.get(key)?.(); return []; }
      observe(key, () => space.observeAll(change => registry.publish({ kind: "spacesChanged", payload: { type: "change", change } }, caller.connectionId)), caller);
      return space.list();
    }));
    on("spaces.observe", id, (p, caller) => call(async () => {
      // The client buffers changes until the snapshot arrives. Register first
      // so a concurrent stop cannot be undone when the read completes.
      const stop = observe(caller.connectionId + "/" + p.spaceId, () => space.observe(p.spaceId, change =>
        registry.publish({ kind: "spaceChanged", payload: { type: "change", spaceId: p.spaceId, change } }, caller.connectionId)), caller);
      try {
        const detail = await space.get(p.spaceId);
        if (!detail) stop?.();
        return detail;
      } catch (error) {
        stop?.();
        throw error;
      }
    }));
    on("spaces.unobserve", id, (p, caller) => call(() => watches.get(caller.connectionId + "/" + p.spaceId)?.()));
  });
  return () => { for (const stop of watches.values()) stop(); remove(); };
}
