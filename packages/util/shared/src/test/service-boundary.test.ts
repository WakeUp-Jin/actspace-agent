import { describe, expect, it } from "vitest";
import { coreEvent } from "../runtime-v2/core-events";
import { type BridgeSpec, desktopBridgeContract, desktopBridgeRoutes as routes } from "../desktop-bridge";
import {
  HOST_BRIDGE_EVENTS, HOST_LIMITS, HOST_METHODS, HOST_METHOD_SPECS as specs, HOST_PROTOCOL,
  isHostForwardMethod, isHostMethod, parseHostRequest, SETTINGS_OWNERS,
} from "../host-protocol";

describe("V1 desktop bridge coverage", () => {
  it("routes exactly 201 invokes, 19 events, 4 sends and 2 preload members without channel aliases", () => {
    const entries: Array<{ key: string; spec: BridgeSpec }> = Object.entries(desktopBridgeContract).flatMap(([domain, members]) =>
      Object.entries(members).map(([member, spec]) => ({ key: `${domain}.${member}`, spec })));
    expect(Object.keys(desktopBridgeContract)).toHaveLength(29);
    expect(entries).toHaveLength(226);
    expect(Object.keys(routes).sort()).toEqual(entries.map(e => e.key).sort());
    const counts = { invoke: 0, event: 0, send: 0, local: 0 };
    const channels = new Set<string>();
    for (const { spec } of entries) {
      counts[spec.kind]++;
      if (spec.kind !== "local") channels.add(spec.channel);
    }
    expect(counts).toEqual({ invoke: 201, event: 19, send: 4, local: 2 });
    expect(channels.size).toBe(224);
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
    expect(routes["sessions.setObserved"].methods).toEqual(["sessions.observe", "sessions.unobserve", "sessions.output"]);
    expect(routes["hosts.setModel"].methods).toEqual(["modelConnections.applyRemote"]);
    expect(routes["sessions.getSubAgentTranscript"].methods).toEqual(["sessions.page"]);
    expect(routes["sessions.readContextEntry"].kind).toBe("host");
    expect(routes["tasks.readBackgroundOutput"].kind).toBe("host");
    expect(routes["tasks.stopBackground"].kind).toBe("host");
    expect(routes["agents.list"].kind).toBe("adapter");
  });

  it("keeps native choices and playback on the client and file access on the service", () => {
    expect(routes["skills.install"]).toEqual({ kind: "split", client: "chooseDirectory", methods: ["skills.install"] });
    expect(routes["browserBridge.selectSourceExtension"].client).toBe("chooseDirectory");
    expect(routes["workspaces.openFile"].methods).toEqual(["workspaces.resolvePath"]);
    expect(routes["workspaces.listOpenTools"].kind).toBe("electron");
    expect(routes["browserBridge.openExtensions"].kind).toBe("electron");
    expect(routes["plugins.setBundleEnabled"].methods).toEqual(["plugins.setBundleEnabled", "recovery.disable"]);
    expect(routes["app.relaunch"].methods).toEqual(["host.restart"]);
    expect(routes["hosts.download"].methods).toEqual(["hosts.call", "artifacts.describe", "artifacts.read"]);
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

  it("maps the 13 host topic events, 2 session feeds and 4 native events separately", () => {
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
    expect(host).toHaveLength(13);
    expect(host.sort()).toEqual([...HOST_BRIDGE_EVENTS].sort());
    expect(session.sort()).toEqual(["events.agentStream", "events.sessionLive"]);
    expect(native.sort()).toEqual(["events.quickOpenRequested", "events.resourceFloatState", "events.resourceSample", "events.shuttingDown"]);
  });
});

describe("V1 Host catalog", () => {
  it("derives unique recognized method names from the typed specs", () => {
    expect(HOST_PROTOCOL).toBe("actspace-host/2");
    expect(HOST_METHODS).toEqual(Object.keys(specs));
    expect(new Set(HOST_METHODS).size).toBe(208);
    for (const method of HOST_METHODS) {
      const envelope = { jsonrpc: "2.0", id: 1, method, params: {} };
      expect(parseHostRequest(envelope)).toEqual(envelope);
    }
    for (const method of ["host.setModel", "hosts.setModel", "toString", "__proto__", "unknown.method"]) {
      expect(isHostMethod(method)).toBe(false);
      expect(() => parseHostRequest({ jsonrpc: "2.0", id: 1, method })).toThrowError(expect.objectContaining({ code: -32601 }));
    }
    expect(() => parseHostRequest({ jsonrpc: "2.0", id: 1, method: "agents.get", params: ["a"] }))
      .toThrowError(expect.objectContaining({ code: -32602 }));
  });

  it("distinguishes scalar wrappers, session leases, commands, configuration and recovery", () => {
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
    expect(specs["hosts.call"].access).toBe("forward");
    for (const method of ["hosts.call", "auth.local", "desk.reply", "devices.list", "host.restart", "recovery.rollback",
      "modelConnections.applyRemote", "files.place", "nonexistent"]) expect(isHostForwardMethod(method)).toBe(false);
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
      "general.showTurnCodeChanges", "general.simplifyThinking", "tools.showFileChangeStats",
    ]);
    expect(SETTINGS_OWNERS.general.defaultPermissionMode).toBe("service");
    expect(SETTINGS_OWNERS.models.connections).toBe("service");
    expect(SETTINGS_OWNERS.media.speech).toBe("service");
    expect(routes["settings.getV4"].client).toBe("mergeSettings");
    expect(routes["settings.updateV4"].client).toBe("saveSettings");
  });
});
