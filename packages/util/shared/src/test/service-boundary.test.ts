import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT_ID, type AgentRecord } from "../space";
import { coreEvent } from "../runtime-v2/core-events";
import { type BridgeSpec, desktopBridgeContract, desktopBridgeRoutes as routes } from "../desktop-bridge";
import {
  HOST_BRIDGE_EVENTS, HOST_LIMITS, HOST_METHODS, HOST_METHOD_SPECS as specs, HOST_PROTOCOL,
  isHostForwardMethod, isHostMethod, isInvitableAgent, isSessionChildFacts, parseHostRequest, SETTINGS_OWNERS,
} from "../host-protocol";

it("accepts sparse child facts and rejects malformed or unrelated panel data", () => {
  expect(isSessionChildFacts({ cx: { model: "gpt", totalTokens: 0, activity: "正在分析" }, local: { totalTokens: 4 } })).toBe(true);
  for (const bad of [null, [], { "": {} }, { cx: null }, { cx: [] }, { cx: { activity: 1 } }, { cx: { model: false } },
    { cx: { totalTokens: -1 } }, { cx: { totalTokens: 0.2 } }, { cx: { totalTokens: "1" } }, { cx: { transcript: "raw" } }]) {
    expect(isSessionChildFacts(bad)).toBe(false);
  }
});

describe("V1 desktop bridge coverage", () => {
  it("routes exactly 206 invokes, 20 events, 4 sends and 2 preload members without channel aliases", () => {
    const entries: Array<{ key: string; spec: BridgeSpec }> = Object.entries(desktopBridgeContract).flatMap(([domain, members]) =>
      Object.entries(members).map(([member, spec]) => ({ key: `${domain}.${member}`, spec })));
    expect(Object.keys(desktopBridgeContract)).toHaveLength(28);
    expect(desktopBridgeContract).not.toHaveProperty("review");
    expect(entries).toHaveLength(232);
    expect(Object.keys(routes).sort()).toEqual(entries.map(e => e.key).sort());
    const counts = { invoke: 0, event: 0, send: 0, local: 0 };
    const channels = new Set<string>();
    for (const { spec } of entries) {
      counts[spec.kind]++;
      if (spec.kind !== "local") channels.add(spec.channel);
    }
    expect(counts).toEqual({ invoke: 206, event: 20, send: 4, local: 2 });
    expect(channels.size).toBe(230);
    expect(Object.keys(routes).filter(key => routes[key as keyof typeof routes].kind === "preload").sort())
      .toEqual(["appearance.setUiZoom", "dialogs.getPathForFile"]);
  });

  it("every service dependency exists and direct calls preserve their domain and action", () => {
    for (const [key, route] of Object.entries(routes)) {
      if (route.kind === "host") {
        expect(route.method).toBe(key);
        expect(isHostMethod(route.method)).toBe(true);
      } else if (route.kind === "adapter" || route.kind === "split") {
        expect(route.methods.length).toBeGreaterThan(0);
        expect(route.methods.every(isHostMethod)).toBe(true);
        expect(new Set(route.methods).size).toBe(route.methods.length);
      }
    }
    expect(routes["tasks.abort"].methods).toEqual(["tasks.command"]);
    expect(routes["approvals.submit"].methods).toEqual(["approvals.decide"]);
    expect(routes["sessions.setObserved"].methods).toEqual(["sessions.observe", "sessions.unobserve", "sessions.output", "sessions.pauseOutput"]);
    expect(routes["hosts.setModel"].methods).toEqual(["modelConnections.applyRemote"]);
    expect(routes["sessions.getSubAgentTranscript"].methods).toEqual(["sessions.page"]);
    expect(routes["sessions.readContextEntry"].kind).toBe("host");
    expect(routes["tasks.readBackgroundOutput"].kind).toBe("host");
    expect(routes["tasks.stopBackground"].kind).toBe("host");
    expect(routes["agents.list"].kind).toBe("adapter");
  });

  it("keeps native choices and playback on the client and file access on the service", () => {
    expect(routes["skills.install"]).toEqual({ kind: "split", client: "chooseDirectory", methods: ["skills.install"] });
    expect(routes["workspaces.openFile"].methods).toEqual(["workspaces.resolvePath"]);
    expect(routes["workspaces.listOpenTools"].kind).toBe("electron");
    expect(routes["plugins.setBundleEnabled"].methods).toEqual(["plugins.setBundleEnabled", "recovery.disable"]);
    expect(routes["app.relaunch"]).toEqual({ kind: "split", client: "restartService", methods: ["host.restart"] });
    expect(routes["computerUse.resetSystemPermissions"]).toEqual({ kind: "electron" });
    expect(isHostMethod("computerUse.resetSystemPermissions")).toBe(false);
    expect(routes["app.getLocalServiceNotice"].kind).toBe("electron");
    expect(routes["app.retryLocalService"].kind).toBe("electron");
    expect(routes["updates.start"].kind).toBe("electron");
    expect(routes["engines.getPath"].kind).toBe("electron");
    expect(routes["engines.selectPath"].kind).toBe("electron");
    expect(routes["engines.resetPath"].kind).toBe("electron");
    expect(routes["engines.detect"].kind).toBe("host");
    expect(routes["engines.models"].kind).toBe("host");
    expect(routes["hosts.download"].methods).toEqual(["artifacts.describe", "artifacts.read"]);
    expect(routes["sessions.readArtifact"].methods).toEqual(["artifacts.describe", "artifacts.read"]);
    expect(routes["dialogs.importComposerImage"].methods).toContain("uploads.finish");
    expect(routes["englishLearning.previewSpeech"]).toEqual({
      kind: "split", client: "playAudio",
      methods: ["englishLearning.previewSpeech", "englishLearning.readSpeech", "englishLearning.finishSpeech"],
    });
    expect(HOST_LIMITS.sessionImageBytes / HOST_LIMITS.chunkBytes).toBe(100);
    expect(HOST_LIMITS.fileBytes).toBe(20 * 1024 * 1024);
    expect(Math.ceil(HOST_LIMITS.chunkBytes / 3) * 4).toBeLessThan(HOST_LIMITS.frameBytes);
  });

  it("maps the 12 host topic events, 2 session feeds and 6 native events separately", () => {
    const host: string[] = [], session: string[] = [], native: string[] = [];
    for (const [key, route] of Object.entries(routes)) {
      if (!key.startsWith("events.")) continue;
      if (route.kind === "hostEvent") {
        expect(key).toBe(`events.${route.event}`);
        host.push(route.event);
      } else if (route.kind === "sessionEvent") {
        session.push(key);
        expect(route.events).toEqual(["live", "tasks", "projection", "approvals", "session-changed", "resync-required"]);
      } else if (route.kind === "electron") native.push(key);
    }
    expect(host).toHaveLength(12);
    expect(host).not.toContain("reviewChanged");
    expect(host.sort()).toEqual([...HOST_BRIDGE_EVENTS].sort());
    expect(session.sort()).toEqual(["events.agentStream", "events.sessionLive"]);
    expect(native.sort()).toEqual(["events.fileOpenersChanged", "events.localServiceNoticeChanged", "events.quickOpenRequested", "events.resourceFloatState", "events.resourceSample", "events.shuttingDown"]);
  });
});

describe("V1 Host catalog", () => {
  it("derives unique recognized method names from the typed specs", () => {
    expect(HOST_PROTOCOL).toBe("actspace-host/2");
    expect(HOST_METHODS).toEqual(Object.keys(specs));
    expect(new Set(HOST_METHODS).size).toBe(213);
    expect(HOST_METHODS.some(method => method.startsWith("review."))).toBe(false);
    expect(HOST_METHODS.filter(method => method.startsWith("hand."))).toEqual([
      "hand.tools", "hand.evaluate", "hand.call", "hand.readOutput", "hand.cancel", "hand.result",
    ]);
    for (const method of HOST_METHODS) {
      const envelope = { jsonrpc: "2.0", id: 1, method, params: {} };
      expect(parseHostRequest(envelope)).toEqual(envelope);
    }
    for (const method of ["browserBridge.getStatus", "browserBridge.connect", "desk.pending", "desk.reply", "files.place", "host.setModel", "hosts.setModel", "toString", "__proto__", "unknown.method"]) {
      expect(isHostMethod(method)).toBe(false);
      expect(() => parseHostRequest({ jsonrpc: "2.0", id: 1, method })).toThrowError(expect.objectContaining({ code: -32601 }));
    }
    expect(() => parseHostRequest({ jsonrpc: "2.0", id: 1, method: "agents.get", params: ["a"] }))
      .toThrowError(expect.objectContaining({ code: -32602 }));
  });

  it("distinguishes scalar wrappers, session leases, commands, configuration and recovery", () => {
    for (const method of ["spaces.sendMember", "spaces.stopMember", "spaces.setMemberPermission", "spaces.markViewed"] as const) {
      expect(specs[method]).toMatchObject({ scope: "service", access: "write" });
      expect(specs[method].field).toBeUndefined();
      expect(isHostForwardMethod(method)).toBe(true);
    }
    expect(specs["agents.get"].field).toBe("agentId");
    expect(specs["agents.watch"].field).toBe("enabled");
    expect(specs["spaces.watchList"].field).toBe("enabled");
    expect(specs["hosts.reconnect"].field).toBe("connectionId");
    expect(specs["sessions.openSideChat"].sessionField).toBe("parentSessionId");
    expect(specs["sessions.listSideChats"].sessionField).toBe("parentSessionId");
    expect(specs["tasks.command"].access).toBe("command");
    expect(specs["tasks.stopBackground"]).toMatchObject({ scope: "session", access: "write" });
    expect(specs["sessions.readContextEntry"]).toMatchObject({ scope: "session", access: "read" });
    expect(specs["recovery.status"].access).toBe("read");
    for (const method of ["recovery.rollback", "recovery.disable", "settings.updateListener", "settings.updateV4",
      "subscriptions.create", "modelConnections.update", "plugins.setBundleEnabled", "hosts.remove"] as const) {
      expect(specs[method]).toMatchObject({ scope: "service", access: "write", revision: true });
    }
    for (const method of ["host.restart", "host.shutdown", "auth.local", "devices.pairCode", "devices.list", "devices.revoke"]) {
      expect(isHostMethod(method)).toBe(true);
    }
  });

  it("allows a single hop without forwarding entry-only methods", () => {
    expect(isHostMethod("hosts.call")).toBe(false);
    const envelope = { jsonrpc: "2.0", id: 1, method: "agents.list", targetHostId: "h" };
    expect(parseHostRequest(envelope).targetHostId).toBe("h");
    expect(() => parseHostRequest({ ...envelope, forwarded: true })).toThrow("Invalid forwarding target");
    for (const method of ["peer.request", "peers.setPolicy", "settings.getListener"])
      expect(() => parseHostRequest({ ...envelope, method })).toThrow("Invalid forwarding target");
    for (const method of ["hosts.call", "auth.local", "devices.list", "host.restart", "recovery.rollback",
      "modelConnections.applyRemote", "nonexistent"]) expect(isHostForwardMethod(method)).toBe(false);
    for (const method of ["host.describe", "sessions.observe", "sessions.unobserve", "artifacts.read", "agents.get",
      "settings.getV4", "modelConnections.create"]) expect(isHostForwardMethod(method)).toBe(true);
  });

  it("journals choosing and clearing a session model independently of any request", () => {
    const selection = { connectionId: "c", model: "model", thinkingEnabled: false };
    expect(coreEvent("session/model-set", { selection })).toMatchObject({
      type: "session/model-set", data: { selection }, eventVersion: 1,
    });
    expect(coreEvent("session/model-set", { selection: null }).data).toEqual({ selection: null });
  });

  it("separates device preferences from service settings field by field", () => {
    const client = Object.entries(SETTINGS_OWNERS).flatMap(([namespace, fields]) =>
      Object.entries(fields).filter(([, owner]) => owner === "client").map(([field]) => `${namespace}.${field}`));
    expect(client.sort()).toEqual([
      "activity.usage", "general.englishLearning", "general.performanceMonitoring", "general.shortcuts",
      "general.showTurnCodeChanges", "general.simplifyThinking", "general.spaceMessageFlow", "tools.showFileChangeStats",
    ]);
    expect(SETTINGS_OWNERS.general.defaultPermissionMode).toBe("service");
    expect(SETTINGS_OWNERS.models.connections).toBe("service");
    expect(SETTINGS_OWNERS.media.speech).toBe("service");
    expect(routes["settings.getV4"].client).toBe("mergeSettings");
    expect(routes["settings.updateV4"].client).toBe("saveSettings");
  });
});

describe("V1 round 2 route requirements", () => {
  it("can read a submitted artifact again before uploading and resending an edit", () => {
    expect(routes["tasks.submit"].methods).toEqual([
      "tasks.submit", "tasks.lookup", "artifacts.describe", "artifacts.read",
      "uploads.begin", "uploads.status", "uploads.write", "uploads.finish", "uploads.abort",
    ]);
  });

  it("provides size and bounded text for workspace files and an entry-only path for the original session image", () => {
    expect(routes["dialogs.showArtifactContextMenu"].methods).toEqual([
      "workspaces.resolvePath", "workspaces.statFile", "workspaces.readTextChunk",
      "artifacts.resolvePath", "artifacts.describe", "artifacts.read",
    ]);
    expect(HOST_LIMITS.copyTextBytes).toBe(2 * 1024 * 1024);
    expect(specs["workspaces.readTextChunk"].access).toBe("read");
    expect(specs["artifacts.resolvePath"].scope).toBe("session");
    expect(isHostForwardMethod("artifacts.resolvePath")).toBe(false);
  });

  it("a 1.5 MiB Markdown edit exceeds a frame but fits six checked chunks with their RPC envelopes", () => {
    const edit = "a".repeat(1536 * 1024);
    const target = { workspaceRoot: "/project", relativePath: "notes.md" };
    expect(JSON.stringify({ ...target, content: edit }).length).toBeGreaterThan(HOST_LIMITS.frameBytes);
    const methods = routes["workspaces.writeMarkdownFile"].methods;
    expect(methods).toEqual(["workspaces.writeMarkdownFile", "workspaces.beginMarkdownWrite",
      "workspaces.writeMarkdownChunk", "workspaces.abortMarkdownWrite"]);
    expect(methods.every(isHostForwardMethod)).toBe(true);
    const wire = JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "workspaces.writeMarkdownChunk",
      params: { writeId: "w", offset: 0, data: "A".repeat(Math.ceil(HOST_LIMITS.chunkBytes / 3) * 4), sha256: "a".repeat(64) },
    });
    expect(wire.length).toBeLessThan(HOST_LIMITS.frameBytes);
    expect(edit.length / HOST_LIMITS.chunkBytes).toBe(6);
  });

  it("can acquire a temporary observation to find runId and release only that subscription", () => {
    expect(routes["sessions.liveOutput"].methods).toEqual(["sessions.observe", "sessions.output", "sessions.unobserve"]);
  });

  it("only invites the selected runnable, local, global instance", () => {
    expect(DEFAULT_AGENT_ID).toBe("agt_main");
    const agent: AgentRecord = {
      id: "agt_2", schemaVersion: 1, origin: "user", scope: "global", name: "A", createdAt: "now",
      avatar: 1, description: "", model: null, runnable: true,
    };
    expect(isInvitableAgent(agent, agent.id)).toBe(true);
    expect(isInvitableAgent(agent, DEFAULT_AGENT_ID)).toBe(false);
    expect(isInvitableAgent(null, agent.id)).toBe(false);
    for (const patch of [
      { runnable: false }, { runnable: undefined }, { scope: { space: "s" } }, { scope: { session: "s" } },
      { origin: "server" }, { server: { hostId: "h" } }, { engine: "codex" },
    ] as const) expect(isInvitableAgent({ ...agent, ...patch }, agent.id)).toBe(false);
  });
});
