import { expect, it, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { desktopBridgeContract as contract, desktopBridgeRoutes } from "@actspace/shared/desktop-bridge";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { registerFixedRendererIpc } from "../remote-hosts/desktop-adapter";
import { DesktopRpc } from "../service";
import { ClientSettings } from "../client-settings";
import { HostError } from "@actspace/shared/host-protocol";
import { remoteSessionKey } from "../remote-hosts/session-router";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const { handlers, listeners, showMessageBox } = vi.hoisted(() => ({ handlers: new Map(), listeners: new Map(), showMessageBox: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: {
  handle: (key, fn) => { if (handlers.has(key)) throw Error(key); handlers.set(key, fn); },
  on: (key, fn) => listeners.set(key, fn),
  removeHandler: key => handlers.delete(key), removeListener: key => listeners.delete(key),
}, dialog: { showMessageBox }, Menu: {}, nativeImage: {}, nativeTheme: {}, shell: {}, app: { getVersion: () => "desktop" } }));
afterEach(() => { handlers.clear(); listeners.clear(); });
function setup(desktopRoot?: string, startup: Promise<void> = Promise.resolve()) {
  const send = vi.fn();
  const webContents = { mainFrame: {}, send };
  const window = { isDestroyed: vi.fn(() => false), webContents, reload: vi.fn() };
  const hello = { state: "ready", epoch: "e", programVersion: "initial" };
  const call = vi.fn(async (method, input, hostId?) => {
    if (method === "hosts.list") return [];
    if (method === "host.observe") return { subscriptionId: "global", snapshot: { approvals: [] } };
    if (method === "agents.list" || method === "agents.watch") return { ok: true, value: [{ id: "agt_main" }, { id: "agt_1" }] };
    if (hostId && method === "settings.getV4") return { revision: "remote" };
    if (hostId && method === "sessions.create") return { sessionId: "s", historyGeneration: 0 };
    if (hostId && method === "sessions.page") return { sessionId: "s", snapshot: { sessionId: "s", historyGeneration: 0, sessionGrants: [] }, projection: {}, window: { events: [] } };
    return null;
  });
  const localService = { localServiceNotice: "unavailable" as const, retryLocalService: vi.fn() };
  const speech = { play: vi.fn(), stop: vi.fn() };
  const log = vi.fn();
  const ipc = registerFixedRendererIpc({ rpc: new DesktopRpc({ call }), settings: { subscribeV4Changes: () => () => {} },
    localService,
    startup, hello: () => hello, speech, log, getMainWindow: () => window.isDestroyed() ? undefined : window, roots: { desktopRoot } });
  const invoke = (spec, input?) => handlers.get(spec.channel)({ sender: webContents, senderFrame: webContents.mainFrame }, input);
  return { ipc, window, hello, call, send, invoke, localService, speech, log };
}

it("stops the desktop player when the service cancels a clip on a settings change", async () => {
  const { ipc, hello, call, speech, log } = setup();
  const bytes = Buffer.from("audio");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const subscriptionId = "global";
  const playback = Promise.withResolvers<void>();
  try {
    await ipc.connected(hello);
    speech.play.mockReturnValueOnce(playback.promise);
    call.mockClear().mockResolvedValueOnce({ size: bytes.length, sha256, data: bytes.toString("base64") });
    ipc.event({ subscriptionId, value: { kind: "speechReady", payload: {
      clipId: "c", size: bytes.length, sha256, expiresAt: Date.now() + 5000,
    } } });
    await vi.waitFor(() => expect(speech.play).toHaveBeenCalledOnce());
    const [, signal] = speech.play.mock.calls[0];
    const change = (speechStatus: "playing" | "idle", revision: number) =>
      ipc.event({ subscriptionId, value: { kind: "englishLearningStateChanged", payload: {
        enabled: false, targetSessionId: null, promptStatus: "off", speechStatus, revision,
        queuedSegments: 0, hasApiKey: true, notice: null, error: null,
      } } });
    change("playing", 2);
    expect(signal.aborted).toBe(false);
    change("idle", 3);
    expect(signal.aborted).toBe(true);
    change("idle", 4);
    playback.resolve();
    await new Promise(resolve => setImmediate(resolve));
    expect(speech.stop).toHaveBeenCalledOnce();
    expect(call.mock.calls.map(([method]) => method)).toEqual(["englishLearning.readSpeech"]);
    expect(log).not.toHaveBeenCalledWith("speech failed", expect.anything());
  } finally {
    playback.resolve();
    ipc.dispose();
  }
});

it("reports and retries a disconnected local transport without issuing a Host call", async () => {
  const { ipc, send, invoke, call, localService } = setup();
  try {
    call.mockClear();
    expect(await invoke(contract.app.getLocalServiceNotice)).toBe("unavailable");
    await invoke(contract.app.retryLocalService);
    expect(localService.retryLocalService).toHaveBeenCalledOnce();
    expect(call).not.toHaveBeenCalled();
    ipc.localServiceNoticeChanged("reconnecting");
    ipc.localServiceNoticeChanged(null);
    expect(send).toHaveBeenCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.localServiceNoticeChanged, "reconnecting");
    expect(send).toHaveBeenLastCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.localServiceNoticeChanged, null);
  } finally { ipc.dispose(); }
});

it("records a saved probe against its original settings revision without forwarding provider text or models", async () => {
  const { ipc, invoke, call } = setup();
  try {
    const input = { kind: "saved", connectionId: "c" };
    const probe = { ok: false, checkedAt: "2026-11-12T01:02:03.004Z", message: "fixture-private", models: [] };
    call.mockClear().mockResolvedValueOnce({ revision: "before" }).mockResolvedValueOnce(probe).mockResolvedValueOnce({ ok: true });
    await expect(invoke(contract.modelConnections.probe, input)).resolves.toEqual(probe);
    expect(call.mock.calls.map(args => args.slice(0, 2))).toEqual([
      ["settings.getV4", {}],
      ["modelConnections.probe", input],
      ["modelConnections.update", { connectionId: "c", expectedRevision: "before", probe: { ok: false, checkedAt: probe.checkedAt } }],
    ]);
    const draft = { kind: "draft", draft: { templateId: "custom", apiKey: "fixture" } };
    call.mockClear().mockResolvedValueOnce(probe);
    await expect(invoke(contract.modelConnections.probe, draft)).resolves.toEqual(probe);
    expect(call).toHaveBeenCalledTimes(1);
  } finally { ipc.dispose(); }
});

it("holds the initial renderer bootstrap until the local service finishes starting", async () => {
  const startup = Promise.withResolvers<void>();
  const { ipc, invoke, hello } = setup(undefined, startup.promise);
  try {
    const response = invoke(contract.app.getBootstrapState);
    await Promise.resolve();
    hello.programVersion = "ready-version";
    startup.resolve();
    await expect(response).resolves.toMatchObject({ appVersion: "ready-version" });
  } finally { ipc.dispose(); }
});

it("does not start recovery if the window closed during startup", async () => {
  const startup = Promise.withResolvers<void>();
  const { ipc, invoke, hello, window, call } = setup(undefined, startup.promise);
  try {
    const response = invoke(contract.app.getBootstrapState);
    hello.state = "blocked";
    window.isDestroyed.mockReturnValue(true);
    startup.resolve();
    await expect(response).resolves.toMatchObject({ appVersion: "desktop" });
    expect(call).not.toHaveBeenCalled();
  } finally { ipc.dispose(); }
});

it.each(["getState", "select", "pause", "resume", "stop"] as const)("routes computerUse.%s locally and rejects a remote or forged window before RPC", async name => {
  const { ipc, invoke, call } = setup();
  const spec = contract.computerUse[name];
  const input = { sessionId: "local" };
  try {
    call.mockClear().mockResolvedValueOnce({ status: "idle" });
    await expect(invoke(spec, input)).resolves.toEqual({ status: "idle" });
    expect(call.mock.calls[0].slice(0, 2)).toEqual([`computerUse.${name}`, input]);
    expect(call.mock.calls[0][2]).toBeUndefined();
    const remote = remoteSessionKey({ hostId: "peer", sessionId: "local" });
    await expect(invoke(spec, { sessionId: remote })).rejects.toThrow("Invalid local computer use session");
    await expect(invoke(spec, { ...input, windowId: 1 })).rejects.toThrow("Invalid local computer use session");
    expect(call).toHaveBeenCalledOnce();
  } finally { ipc.dispose(); }
});

it.each([
  ["permissions", {}, { accessibility: true, screenRecording: false }],
  ["permissions", { request: "screenRecording" }, { accessibility: true, screenRecording: true }],
  ["resetApplications", {}, { ok: true }],
  ["applicationRequest", { sessionId: "local", requestId: "r" }, { name: "Notes", purpose: "read", windows: ["A"], alreadyAllowed: false }],
  ["decideApplication", { sessionId: "local", requestId: "r", decision: "always", windowIndex: 0 }, { ok: true }],
] as const)("routes computerUse.%s without a forwarding target", async (name, input, output) => {
  const { ipc, invoke, call } = setup();
  try {
    const spec = contract.computerUse[name];
    call.mockClear().mockResolvedValueOnce(output);
    await expect(invoke(spec, input)).resolves.toEqual(output);
    expect(call.mock.calls[0].slice(0, 2)).toEqual([`computerUse.${name}`, input]);
    expect(call.mock.calls[0][2]).toBeUndefined();
    await expect(invoke(spec, { ...input, hostId: "peer" })).rejects.toThrow("Invalid local computer use");
    await expect(invoke(spec, { ...input, sessionId: "host:malformed" })).rejects.toThrow("Invalid local computer use");
    expect(call).toHaveBeenCalledOnce();
  } finally { ipc.dispose(); }
});

it.each(["background", "foreground"])("forwards %s only on computerUse.select", async mode => {
  const { ipc, invoke, call } = setup();
  const input = { sessionId: "local", mode };
  const state = { status: "waiting", title: "Window A", mode };
  try {
    call.mockClear().mockResolvedValueOnce(state);
    await expect(invoke(contract.computerUse.select, input)).resolves.toEqual(state);
    expect(call.mock.calls[0].slice(0, 2)).toEqual(["computerUse.select", input]);
    expect(call.mock.calls[0][2]).toBeUndefined();
    await expect(invoke(contract.computerUse.resume, input)).rejects.toThrow("Invalid local computer use session");
    await expect(invoke(contract.computerUse.select, { ...input, mode: "automatic" })).rejects.toThrow("Invalid local computer use session");
    expect(call).toHaveBeenCalledOnce();
  } finally { ipc.dispose(); }
});

it("routes member actions to their owning Space without opening or writing a session", async () => {
  const { ipc, invoke, call } = setup();
  const panel = { spaceId: "space", agentId: "agt_peer_1_h_agt_main" };
  const actions = [
    ["sendMember", { ...panel, requestId: "r", input: "go" }, { callId: "c" }],
    ["stopMember", { ...panel, callId: "c" }, { callIds: ["c"] }],
    ["setMemberPermission", { ...panel, permissionMode: "full-access", version: 2 }, { permissionMode: "default", version: 3 }],
    ["markViewed", { spaceId: panel.spaceId, viewId: "join-1" }, undefined],
  ] as const;
  try {
    for (const [name, input, value] of actions) {
      const response = { ok: true, value };
      call.mockClear().mockResolvedValueOnce(response);
      expect(await invoke(contract.spaces[name], input)).toEqual(response);
      expect(call).toHaveBeenCalledOnce();
      expect(call.mock.calls[0].slice(0, 2)).toEqual([`spaces.${name}`, input]);
      expect(call.mock.calls[0][2]).toBeUndefined();
    }
    const offline = { ok: false, code: "UNAVAILABLE", message: "Peer disconnected" };
    call.mockResolvedValueOnce(offline);
    expect(await invoke(contract.spaces.setMemberPermission, { ...panel, permissionMode: "default", version: 2 })).toEqual(offline);
  } finally { ipc.dispose(); }
});

it("delivers the original member letter and the matching run on a remote task refresh", async () => {
  const { ipc, invoke, call } = setup();
  const sessionId = remoteSessionKey({ hostId: "peer", sessionId: "worker" });
  const content = { kind: "composer-task", original: { sender: "user" }, prepared: "核对第二批",
    serviceCall: { sender: "user", callId: "member-letter" } };
  try {
    for (const state of ["running", "completed"]) {
      const snapshot = { sessionId: "worker", tasks: [{ taskId: "task", content, runId: "run" }], runs: [{ taskId: "task", runId: "run", state }] };
      call.mockResolvedValueOnce({ snapshot });
      expect(await invoke(contract.tasks.command, { sessionId, op: "snapshot" })).toEqual({ snapshot: { ...snapshot, sessionId } });
      expect(call).toHaveBeenLastCalledWith("tasks.command", { sessionId: "worker", op: "snapshot" }, "peer");
    }
  } finally { ipc.dispose(); }
});

const browse = (items = []) => ({ items, groups: [], indexing: false, failed: 0 });
const observation = (sessionId, title, fromSeq = 0, throughJournalSeq = 0) => ({
  sessionId, projection: { sessionId, throughJournalSeq }, activeMessageIds: ["user", "reply"], deferredToolCalls: [],
  snapshot: { sessionId, title, historyGeneration: 0, throughJournalSeq, sessionGrants: [], tools: [], messages: [{ messageId: fromSeq ? "reply" : "user", content: title }] },
  window: { events: Array.from({ length: throughJournalSeq - fromSeq + 1 }, (_, i) => ({ sessionId, seq: fromSeq + i })),
    fromSeq, beforeSeq: fromSeq || null, throughJournalSeq, turnOffset: fromSeq, requestOffset: fromSeq },
});
it("本机和远端列表只在未命名时显示新会话", async () => {
  const { invoke, call, ipc } = setup();
  call.mockImplementation(async (method) => {
    if (method === "hosts.list") return [{ hostId: "peer", state: "connected" }];
    return [null, "New chat"].map((title, index) => ({
      sessionId: String(index), metadata: { archived: false, title }, updatedAt: "today",
    }));
  });
  try {
    const items = await invoke(contract.sessions.list);
    expect(items).toHaveLength(4);
    for (const hostId of [undefined, "peer"]) {
      const titles = items.filter(item => item.hostId === hostId).map(item => item.title);
      expect(titles).toEqual(["新会话", "New chat"]);
    }
  } finally { ipc.dispose(); }
});

it("keeps both search pages local even with a connected peer and exposes hit 51", async () => {
  const { invoke, call, ipc } = setup();
  call.mockImplementation(async (method, params, hostId) => {
    if (method === "hosts.list") return [{ hostId: "peer", state: "connected" }];
    if (hostId) throw Error("leaked search");
    if (params.after === "opaque") return browse([{ id: "51" }]);
    return { ...browse(Array.from({ length: 50 }, (_, i) => ({ id: String(i + 1) }))), nextCursor: "opaque" };
  });
  const query = { search: "uniquevequery", limit: 50 };
  const page = await invoke(contract.sessions.listPage, query);
  expect(page.items).toHaveLength(50);
  expect(page.nextCursor).toBe("opaque");
  expect((await invoke(contract.sessions.listPage, { ...query, after: page.nextCursor })).items).toEqual([{ id: "51" }]);
  expect(call.mock.calls.map(([method]) => method)).toEqual(["sessions.browse", "sessions.browse"]);
  ipc.dispose();
});
it("keeps already-read pages and snapshots isolated by peer and cursor across service and desktop restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "remote-history-"));
  const key = hostId => remoteSessionKey({ hostId, sessionId: "same" });
  let state = "connected";
  const transport = async (method, params, hostId) => {
    if (method === "hosts.list") return ["a", "b"].map(hostId => ({ id: hostId, hostId, state }));
    if (!hostId && method === "sessions.browse") return browse();
    if (!hostId && method === "sessions.list") return [];
    if (method === "settings.getV4") return { revision: "r" };
    if (method === "hosts.remove") return null;
    if (state !== "connected") throw new HostError("NOT_FOUND", "Host is offline");
    if (method === "sessions.browse") return { ...browse([{ id: "same", title: hostId, updatedAt: "today" }]), nextCursor: "same" };
    if (method === "sessions.list") return [{ sessionId: "same", metadata: { archived: false, title: hostId }, updatedAt: "today" }];
    if (method === "sessions.getPreview") return { sessionId: "same" };
    if (method === "sessions.page") return params.beforeSeq ? observation("same", "old-" + hostId) : observation("same", hostId, 1, 1);
    throw Error(method);
  };
  try {
    for (const online of [true, false]) {
      state = online ? "connected" : "offline";
      const { ipc, invoke, call } = setup(root);
      call.mockImplementation(transport);
      const ids = ["a", "b"].map(key);
      const page = await invoke(contract.sessions.listPage);
      expect(page.items.map(i => i.id).sort()).toEqual([...ids].sort());
      expect(page.items.map(i => i.connectionState)).toEqual([state, state]);
      expect((await invoke(contract.sessions.list)).map(i => i.id).sort()).toEqual([...ids].sort());
      for (const hostId of ["a", "b"]) {
        const sessionId = key(hostId);
        const group = await invoke(contract.sessions.listPage, { hostId });
        expect(group.nextCursor).toBe(sessionId);
        await invoke(contract.sessions.listPage, { hostId, after: sessionId });
        if (online) expect(call).toHaveBeenLastCalledWith("sessions.browse", { after: "same" }, hostId);
        const current = await invoke(contract.sessions.getObservation, { sessionId });
        expect(current.snapshot).toMatchObject({ sessionId, title: hostId });
        expect((await invoke(contract.sessions.getPage, { sessionId, beforeSeq: 1 })).snapshot.title).toBe("old-" + hostId);
        expect((await invoke(contract.sessions.getPreview, { sessionId })).sessionId).toBe(sessionId);
        expect((await invoke(contract.sessions.get, { sessionId })).sessionId).toBe(sessionId);
      }
      if (online) {
        state = "offline";
        ipc.disconnected();
        expect((await invoke(contract.sessions.getObservation, { sessionId: key("a") })).snapshot.title).toBe("a");
      } else {
        const input = { sessionId: key("a") };
        await expect(invoke(contract.sessions.rename, { ...input, title: "forbidden" })).rejects.toThrow("offline");
        await expect(invoke(contract.sessions.getPage, { ...input, beforeSeq: 99 })).rejects.toThrow("offline");
        await invoke(contract.hosts.remove, "a");
        await expect(invoke(contract.sessions.getObservation, input)).rejects.toThrow("offline");
        expect((await invoke(contract.sessions.getObservation, { sessionId: key("b") })).snapshot.title).toBe("b");
      }
      ipc.dispose();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
it("expires a child transcript and all its cursors on an update without dropping the host list", async () => {
  const root = await mkdtemp(join(tmpdir(), "history-edit-"));
  const { ipc, invoke, call } = setup(root);
  const hostId = "peer", sessionId = remoteSessionKey({ hostId, sessionId: "child" });
  const transcriptRef = { kind: "subagent_transcript", sessionId, agentRunId: "run", runId: "child" };
  const transcript = () => invoke(contract.sessions.getSubAgentTranscript, { transcriptRef });
  let state = "connected", historyGeneration = 0;
  call.mockImplementation(async (method, params) => {
    if (method === "hosts.list") return [{ hostId, state }];
    if (state === "offline") throw new HostError("NOT_FOUND", "Host is offline");
    if (method === "sessions.browse") return browse([{ id: "parent", title: "untouched" }]);
    if (method === "sessions.update") return { sessionId: "child", historyGeneration: ++historyGeneration };
    if (method === "sessions.page") {
      const page = observation("child", "child");
      page.snapshot.historyGeneration = historyGeneration;
      page.window.events = [];
      return page;
    }
    throw Error(method);
  });
  try {
    await invoke(contract.sessions.listPage, { hostId });
    await invoke(contract.sessions.getPage, { sessionId, beforeSeq: 45 });
    await transcript();
    await transcript();
    await invoke(contract.sessions.rename, { sessionId, title: "edited" });
    await transcript();
    expect(call.mock.calls.filter(([m]) => m === "sessions.page")).toHaveLength(3);
    state = "offline";
    await expect(invoke(contract.sessions.getPage, { sessionId, beforeSeq: 45 })).rejects.toThrow("offline");
    expect((await invoke(contract.sessions.getPage, { sessionId })).snapshot.historyGeneration).toBe(1);
    expect((await invoke(contract.sessions.listPage, { hostId })).items[0].title).toBe("untouched");
  } finally { ipc.dispose(); await rm(root, { recursive: true, force: true }); }
});
it("refuses to copy pages from different histories even when the cursor matches", async () => {
  const { ipc, invoke, call } = setup();
  const latest = observation("s", "last", 45, 136), older = observation("s", "first", 0, 44);
  older.snapshot.historyGeneration = 1;
  call.mockResolvedValueOnce(latest).mockResolvedValueOnce(older);
  try { await expect(invoke(contract.sessions.get, { sessionId: "s" })).rejects.toThrow("历史已变更"); }
  finally { ipc.dispose(); }
});
it("copies all windows with the initial question and newest state and rejects gaps", async () => {
  const { ipc, invoke, call } = setup();
  const input = { sessionId: "s" };
  const latest = observation("s", "last", 120, 219);
  latest.window.events.unshift({ sessionId: "s", seq: 7 });
  call.mockResolvedValueOnce(latest).mockResolvedValueOnce(observation("s", "middle", 20, 119))
    .mockResolvedValueOnce(observation("s", "first", 0, 19));
  const full = await invoke(contract.sessions.get, input);
  expect(full.window.events.map(e => e.seq)).toEqual(Array.from({ length: 220 }, (_, i) => i));
  expect(full.window).toMatchObject({ beforeSeq: null, throughJournalSeq: 219, turnOffset: 0, requestOffset: 0 });
  expect(full.snapshot.messages.map(m => m.content)).toEqual(["first", "last"]);
  expect(call.mock.calls.map(([, p]) => p.beforeSeq)).toEqual([undefined, 120, 20]);
  call.mockResolvedValueOnce(latest).mockResolvedValueOnce(latest);
  await expect(invoke(contract.sessions.get, input)).rejects.toThrow("分页");
  call.mockResolvedValueOnce(latest);
  expect((await invoke(contract.sessions.getPage, input)).window.beforeSeq).toBe(120);
  ipc.dispose();
});
it("keeps nullable lookups, mode receipts and transport errors distinct", async () => {
  const { ipc, invoke, call } = setup();
  const input = { sessionId: "unknown" };
  for (const spec of [contract.sessions.get, contract.sessions.getPreview]) {
    call.mockRejectedValueOnce(new HostError("NOT_FOUND", "Session not found"));
    expect(await invoke(spec, input)).toBeNull();
    call.mockRejectedValueOnce(new HostError("NOT_FOUND", "Host is offline"));
    await expect(invoke(spec, input)).rejects.toThrow("offline");
  }
  for (const error of ["AGENT_MODE_CONFLICT", "SESSION_BUSY", "WORKSPACE_REQUIRED", "AGENT_MODE_RECOVERY_REQUIRED"]) {
    call.mockRejectedValueOnce(new HostError("CONFLICT", error));
    expect(await invoke(contract.sessions.setAgentMode, { ...input, mode: "chat", expectedRevision: 0 })).toEqual({ ok: false, error });
  }
  ipc.dispose();
});
it("ignores a recovery choice from a replaced service with the same revision", async () => {
  const { ipc, hello, call } = setup();
  const dialog = Promise.withResolvers();
  hello.state = "blocked";
  call.mockResolvedValueOnce({ revision: "r", failure: { pluginId: "p", message: "failure" }, lastGoodRevision: "last" });
  showMessageBox.mockReturnValueOnce(dialog.promise);
  await ipc.connected(hello);
  await new Promise(resolve => setImmediate(resolve));
  hello.epoch = "next";
  dialog.resolve({ response: 2 });
  await new Promise(resolve => setImmediate(resolve));
  expect(call.mock.calls).toEqual([["recovery.status", {}]]);
  ipc.dispose();
});
it("tracks raw forwarded snapshots without serving cached raw results or leaking a stale subscription", async () => {
  const root = await mkdtemp(join(tmpdir(), "raw-history-"));
  const { ipc, invoke, call } = setup(root);
  const hostId = "peer", params = { sessionId: "s" };
  const input = { sessionId: remoteSessionKey({ hostId, ...params }) };
  const old = observation("s", "old"), fresh = observation("s", "edited");
  fresh.snapshot.historyGeneration = 1;
  try {
    call.mockResolvedValueOnce(old).mockResolvedValueOnce(fresh);
    await invoke(contract.sessions.getPage, input);
    await invoke(contract.hosts.call, { hostId, method: "sessions.page", params });
    call.mockResolvedValueOnce({ subscriptionId: "old", generation: 3, snapshot: { observation: old } }).mockResolvedValueOnce(null);
    await expect(invoke(contract.hosts.call, { hostId, method: "sessions.observe", params })).rejects.toThrow("历史已变更");
    expect(call).toHaveBeenLastCalledWith("sessions.unobserve", { subscriptionId: "old", generation: 3 }, hostId);
    call.mockRejectedValueOnce(new HostError("NOT_FOUND", "Host is offline")).mockResolvedValueOnce([{ hostId, state: "offline" }]);
    await expect(invoke(contract.sessions.getPage, input)).rejects.toThrow("offline");
  } finally { ipc.dispose(); await rm(root, { recursive: true, force: true }); }
});
it("releases a raw observer whose reply arrived after renderer reset", async () => {
  const { ipc, invoke, call } = setup();
  const pending = Promise.withResolvers();
  call.mockReturnValueOnce(pending.promise);
  const observe = invoke(contract.hosts.call, { hostId: "h", method: "sessions.observe", params: { sessionId: "s" } });
  await new Promise(resolve => setImmediate(resolve));
  ipc.reset();
  pending.resolve({ subscriptionId: "late", generation: 8 });
  await observe;
  expect(call).toHaveBeenLastCalledWith("sessions.unobserve", { subscriptionId: "late", generation: 8 }, "h");
  ipc.dispose();
});
it.each(["agents.watch", "spaces.watchList"])("orders local %s across a pending stop", async method => {
  const { ipc, invoke, call } = setup();
  const route = method === "agents.watch" ? contract.agents.watch : contract.spaces.watchList;
  const stopping = Promise.withResolvers();
  try {
    await invoke(route, true);
    call.mockReturnValueOnce(stopping.promise);
    const off = invoke(route, false);
    const on = invoke(route, true);
    expect(call).toHaveBeenCalledTimes(2);
    stopping.resolve({ ok: true, value: [] });
    await Promise.all([off, on]);
    expect(call.mock.calls).toEqual([true, false, true].map(enabled => [method, { enabled }]));
  } finally { stopping.resolve(null); ipc.dispose(); }
});
it.each(["agents.watch", "spaces.watchList", "spaces.observe"])("orders forwarded %s per target", async method => {
  const { ipc, invoke, call } = setup();
  const stopping = Promise.withResolvers();
  const detail = method === "spaces.observe";
  const toggle = (hostId, enabled) => invoke(contract.hosts.call, { hostId,
    method: detail && !enabled ? "spaces.unobserve" : method, params: detail ? { spaceId: "space" } : { enabled } });
  try {
    await toggle("a", true);
    call.mockReturnValueOnce(stopping.promise);
    const off = toggle("a", false);
    const on = toggle("a", true);
    await toggle("b", true);
    expect(call.mock.calls.map(c => c[2])).toEqual(["a", "a", "b"]);
    stopping.resolve({ ok: true });
    await Promise.all([off, on]);
    expect(call).toHaveBeenLastCalledWith(method, detail ? { spaceId: "space" } : { enabled: true }, "a");
  } finally { stopping.resolve(null); ipc.dispose(); }
});
it("orders Space watch changes across remounts without delaying other Spaces", async () => {
  const { ipc, invoke, call, send, hello } = setup();
  const stopping = Promise.withResolvers();
  try {
    await ipc.connected(hello);
    await invoke(contract.spaces.observe, "space");
    call.mockClear().mockReturnValueOnce(stopping.promise);
    const stop = invoke(contract.spaces.unobserve, "space");
    const reopened = invoke(contract.spaces.observe, "space");
    await invoke(contract.spaces.observe, "other");
    expect(call.mock.calls).toEqual([["spaces.unobserve", { spaceId: "space" }], ["spaces.observe", { spaceId: "other" }]]);
    stopping.resolve({ ok: true });
    await Promise.all([stop, reopened]);
    expect(call).toHaveBeenLastCalledWith("spaces.observe", { spaceId: "space" });
    const library = { type: "change", spaceId: "space", change: { type: "library-changed" } };
    ipc.event({ subscriptionId: "global", value: { kind: "spaceChanged", payload: library } });
    expect(send).toHaveBeenLastCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.spaceChanged, library);
    for (const [status, connection] of [["awaiting-decision", "online"], ["has-result", "online"], ["working", "online"], ["working", "offline"], ["working", "online"]]) {
      const payload = { type: "change", spaceId: "space", change: { type: "members-changed", members: [{ status, remote: { connection } }] } };
      ipc.event({ subscriptionId: "global", value: { kind: "spaceChanged", payload } });
      expect(send).toHaveBeenLastCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.spaceChanged, payload);
    }
  } finally { stopping.resolve(null); ipc.dispose(); }
});
it("does not replay a queued Space list stop on a replacement socket", async () => {
  const { ipc, invoke, call, hello } = setup();
  const pending = Promise.withResolvers();
  try {
    await ipc.connected(hello);
    call.mockClear().mockReturnValueOnce(pending.promise);
    const first = invoke(contract.spaces.watchList, true);
    const stop = invoke(contract.spaces.watchList, false);
    expect(call).toHaveBeenCalledOnce();
    ipc.disconnected();
    await ipc.connected(hello);
    await invoke(contract.spaces.watchList, true);
    pending.resolve({ ok: true, value: [] });
    await first;
    await expect(stop).rejects.toThrow("服务已断开");
    expect(call.mock.calls.filter(([name]) => name === "spaces.watchList")).toEqual([
      ["spaces.watchList", { enabled: true }], ["spaces.watchList", { enabled: true }],
    ]);
  } finally { pending.resolve(null); ipc.dispose(); }
});
it("retries failed stops on renderer reset and cancels a stale stop when the space is watched again", async () => {
  vi.useFakeTimers();
  const { ipc, invoke, call, send, hello } = setup();
  try {
    await ipc.connected(hello);
    await invoke(contract.agents.watch, true);
    await invoke(contract.spaces.watchList, true);
    await invoke(contract.spaces.observe, "space");
    call.mockClear();
    const full = new HostError("LIMIT_EXCEEDED", "full");
    call.mockRejectedValueOnce(full).mockRejectedValueOnce(full).mockRejectedValueOnce(full);
    ipc.reset();
    await vi.advanceTimersByTimeAsync(0);
    send.mockClear();
    for (const kind of ["agentsChanged", "spacesChanged", "spaceChanged"])
      ipc.event({ subscriptionId: "global", value: { kind, payload: { type: "resync", spaceId: "space" } } });
    expect(send).not.toHaveBeenCalled();
    await invoke(contract.spaces.observe, "space");
    await vi.advanceTimersByTimeAsync(500);
    expect(call.mock.calls.map(([m]) => m)).toEqual(["agents.watch", "spaces.watchList", "spaces.unobserve",
      "spaces.observe", "agents.watch", "spaces.watchList"]);
  } finally { ipc.dispose(); vi.useRealTimers(); }
});
it("registers every main route except separately owned resource monitor channels", () => {
  const { ipc } = setup();
  for (const [key, route] of Object.entries(desktopBridgeRoutes)) {
    const [domain, name] = key.split(".");
    const spec = contract[domain][name];
    if (route.kind === "preload" || spec.kind === "event" || domain === "resourceMonitor") continue;
    expect((spec.kind === "send" ? listeners : handlers).has(spec.channel), key).toBe(true);
  }
  ipc.dispose();
  expect(handlers.size).toBe(0);
});
it("filters agt_main on both roster snapshots and changes, resubscribes and reloads on restart", async () => {
  const { ipc, hello, call, window, send, invoke } = setup();
  await ipc.connected(hello);
  expect((await invoke(contract.agents.list)).value).toEqual([{ id: "agt_1" }]);
  expect((await invoke(contract.agents.watch, true)).value).toEqual([{ id: "agt_1" }]);
  send.mockClear();
  const remove = agentId => ipc.event({ subscriptionId: "global", value: { kind: "agentsChanged", payload: { type: "change", change: { type: "removed", agentId } } } });
  remove("agt_main");
  expect(send).not.toHaveBeenCalled();
  remove("agt_1");
  expect(send).toHaveBeenCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.agentsChanged, expect.objectContaining({ type: "change" }));
  await invoke(contract.app.relaunch);
  expect(call).toHaveBeenLastCalledWith("host.restart", { epoch: "e" });
  ipc.disconnected();
  await ipc.connected({ ...hello, epoch: "next" });
  expect(call).toHaveBeenLastCalledWith("agents.watch", { enabled: true });
  expect(window.reload).toHaveBeenCalledTimes(1);
  ipc.dispose();
});
it.each([0, 1, 2])("routes blocked recovery choice %i with the observed revision", async response => {
  const { ipc, hello, call } = setup();
  hello.state = "blocked";
  call.mockResolvedValueOnce({ revision: "current", failure: { pluginId: "broken", message: "broken" }, lastGoodRevision: "previous" });
  showMessageBox.mockResolvedValueOnce({ response });
  await ipc.connected(hello);
  await new Promise(resolve => setImmediate(resolve));
  expect(call.mock.calls).toEqual([
    ["recovery.status", {}],
    ...(response ? [
      response === 1 ? ["recovery.disable", { pluginId: "broken", expectedRevision: "current" }] : ["recovery.rollback", { expectedRevision: "current" }],
      ["host.restart", { epoch: "e" }],
    ] : []),
  ]);
  ipc.dispose();
});
it("keeps explicit instance IDs and translates only the matching server agent", async () => {
  const { invoke, ipc, call } = setup();
  for (const [agentId, owner] of [["agt_1","agt_1"],["agt_peer_1_h_agt_main","agt_main"],["agt_peer_1_h_agt_2","agt_2"]]) {
    await invoke(contract.sessions.create, { hostId: "h", agentId });
    expect(call).toHaveBeenCalledWith("sessions.create", { agentId: owner }, "h");
  }
  ipc.dispose();
});
it("uses remote revision but submits the selected connection to the local service", async () => {
  const { invoke, ipc, call } = setup();
  const input = { hostId: "h", requestId: "r1", source: null };
  await invoke(contract.hosts.setModel, input);
  expect(call.mock.calls).toEqual([["settings.getV4", {}, "h"],
    ["modelConnections.applyRemote", { ...input, expectedRevision: "remote" }]]);
  ipc.dispose();
});

it("saves a mixed settings change once at each owner and detects a stale composite revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "desktop-settings-"));
  try {
    const snapshot = { revision: "s1", settings: { general: {}, tools: {} } };
    const call = vi.fn(async method => method === "settings.getV4" ? snapshot : { ok: true, snapshot });
    const settings = new ClientSettings(root, new DesktopRpc({ call }), () => false);
    await settings.load();
    const input = { namespace: "tools", expectedRevision: (await settings.get()).revision, patch: { showFileChangeStats: false, plugins: { example: true }, computerUseVisualCursor: false } };
    expect(await settings.update(input)).toMatchObject({ ok: true, snapshot: { settings: { tools: { showFileChangeStats: false } } } });
    expect(call).toHaveBeenCalledWith("settings.updateV4", { namespace: "tools", patch: { plugins: { example: true }, computerUseVisualCursor: false }, expectedRevision: "s1" });
    const saved = JSON.parse(await readFile(settings.path, "utf8"));
    expect(saved.settings.tools).toEqual({ showFileChangeStats: false });
    expect(await settings.update(input)).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(call.mock.calls.filter(([m]) => m === "settings.updateV4")).toHaveLength(1);
    saved.settings.tools.plugins = { example: false };
    await writeFile(settings.path, JSON.stringify(saved));
    await expect(settings.load()).rejects.toThrow("客户端设置字段无效");
    expect((await settings.get()).settings.tools).toEqual({ showFileChangeStats: false });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("projects remote host upload receipts to the original composer session and releases only its generation", async () => {
  const { remoteSessionKey } = await import("../remote-hosts/session-router");
  const { HOST_IPC } = await import("@actspace/shared/host-protocol");
  const { ipc, hello, call, send } = setup();
  const position = { epoch: "e", sourceHostId: "h", sourceEpoch: "r", subscriptionId: "host-h", generation: 9 };
  await ipc.connected(hello);
  call.mockImplementationOnce(async () => ({ ...position, snapshot: { approvals: [] } }));
  const publish = value => ipc.event({ subscriptionId: "global", value });
  publish({ kind: "hostsChanged", payload: [{ hostId: "h", state: "connected" }] });
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith("host.observe", {}, "h"));
  await new Promise(resolve => setImmediate(resolve));
  const payload = { sessionId: "s", bytes: 41, total: 41, submissionId: "submit", state: "finished" };
  publish({ kind: "hostEvent", payload: { hostId: "h", event: { ...position, value: { kind: "hostUploadProgress", payload } } } });
  expect(send).toHaveBeenCalledWith(HOST_IPC.uploadProgress, { ...payload, sessionId: remoteSessionKey({ hostId: "h", sessionId: "s" }) });
  publish({ kind: "hostsChanged", payload: [] });
  expect(call).toHaveBeenCalledWith("host.unobserve", { subscriptionId: "host-h", generation: 9 }, "h");
  ipc.dispose();
});
