import { app, dialog } from "electron";
import { DEFAULT_AGENT_ID, ENGLISH_LEARNING_CHANNELS, type AgentRecord, type SpaceCallResult } from "@actspace/shared";
import { desktopBridgeContract as contract, type LocalServiceNotice } from "@actspace/shared/desktop-bridge";
import { HOST_IPC, isRecord, type HostEvent, type HostHello } from "@actspace/shared/host-protocol";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { registerNative, type NativeOptions } from "../ipc/native";
import { createIpcRegistrar } from "../ipc/registry";
import { registerDirect } from "../ipc/direct";
import { Approvals } from "./approvals";
import { Observations } from "./observations";
import { registerSessions } from "./sessions";
import { RemoteSessionCache } from "./session-cache";
import { RemotePanels } from "./panels";
import { RemoteArtifacts } from "./artifacts";
import { RemoteSessionRouter, remoteSessionKey, sessionRef } from "./session-router";
import { HostTopics } from "./host-topics";
import { Submissions } from "./submissions";
import { SpeechReceiver } from "../transfers";
import type { DesktopSpeechPlayback } from "../speech-playback";

type Options = NativeOptions & {
  startup: Promise<void>;
  localService: { readonly localServiceNotice: LocalServiceNotice; retryLocalService(): void };
  hello(): HostHello | undefined;
  speech: DesktopSpeechPlayback;
  log(message: string, details?: Record<string, unknown>): void;
};
export type FixedRendererIpcRegistration = ReturnType<typeof registerFixedRendererIpc>;

export function visibleAgents(result: SpaceCallResult<AgentRecord[]>): SpaceCallResult<AgentRecord[]> {
  return result.ok ? { ...result, value: result.value.filter(agent => agent.id !== DEFAULT_AGENT_ID) } : result;
}

export function registerFixedRendererIpc(options: Options) {
  const { rpc, settings, getMainWindow, roots } = options;
  const ipc = createIpcRegistrar({ getWindow: getMainWindow });
  const send = (channel: string, payload: unknown) => getMainWindow()?.webContents.send(channel, payload);
  const approvals: Approvals = new Approvals(rpc, send, (id, request) => observations.prepared(id, request));
  const cache: RemoteSessionCache = new RemoteSessionCache(rpc, roots.desktopRoot, ref => panels.forgetSession(ref));
  const panels = new RemotePanels(rpc, Date.now, cache);
  const observations = new Observations(rpc, { send, snapshotGeneration: host => cache.generation(host),
    snapshot: (host, id, value, generation) => cache.snapshot(host, id, value, generation),
    approvals: (host, value) => approvals.publish(host, value),
    child: event => panels.activity.accept(event), invalidate: ref => panels.invalidate(ref) });
  const router = new RemoteSessionRouter(rpc);
  const topics = new HostTopics(rpc, (host, snapshot) => {
    approvals.snapshot(host, snapshot.approvals);
    observations.changed("");
  }, host => { approvals.forgetHost(host); panels.forgetHost(host); });
  const files = new RemoteArtifacts(router, getMainWindow);
  const submissions = new Submissions(rpc, router, files, send);
  const speech = new SpeechReceiver(rpc, options.speech);
  const requestQuickOpen = registerNative(ipc, options, files);
  const unsubscribe = settings.subscribeV4Changes(value => send(RUNTIME_FIXED_RENDERER_CHANNELS.settingsChangedV4, value));
  let agents = false, list = false, restart = false, hostSubscription = "", connection = 0;
  const spaces = new Set<string>();
  registerDirect(ipc, rpc, cache, roots.desktopRoot);
  registerSessions(ipc, rpc, cache);
  async function relaunch() {
    const hello = options.hello();
    if (!hello) throw new Error("本机服务未连接");
    restart = true;
    try { await rpc.request("host.restart", { epoch: hello.epoch }); }
    catch (error) { restart = false; throw error; }
  }
  ipc.handle(contract.app.relaunch, relaunch);
  ipc.handle(contract.app.getLocalServiceNotice, () => options.localService.localServiceNotice);
  ipc.handle(contract.app.retryLocalService, () => options.localService.retryLocalService());
  function localServiceNoticeChanged(notice: LocalServiceNotice) {
    send(RUNTIME_FIXED_RENDERER_CHANNELS.localServiceNoticeChanged, notice);
  }
  ipc.handle(contract.app.getBootstrapState, async () => {
    await options.startup;
    const { dataRoot, sessionRoot, logRoot, tmpRoot, workspaceRoot } = roots;
    const paths = { dataRoot, sessionRoot, logRoot, tmpRoot, workspaceRoot };
    // Closing the startup window cancels the Host. There is no renderer left
    // to receive a connection failure or a recovery dialog.
    if (!getMainWindow()) return { appVersion: app.getVersion(), ...paths };
    const hello = options.hello();
    if (!hello) throw new Error("本机服务未连接");
    if (hello.state === "blocked") {
      const status = await rpc.request("recovery.status", {});
      if (status.failure) throw new Error(status.failure.message);
    }
    return { appVersion: hello.programVersion, ...paths };
  });
  ipc.handle(contract.tasks.submit, input => submissions.submit(input));
  ipc.handle(contract.tasks.command, async input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    const result = await rpc.request("tasks.command", { ...input, sessionId }, hostId);
    return { ...result, snapshot: { ...result.snapshot, sessionId: input.sessionId } };
  });
  ipc.handle(contract.tasks.abort, async input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    const result = await rpc.request("tasks.command", { sessionId, op: "stop", runId: input.agentRunId }, hostId);
    return !result.error;
  });
  ipc.handle(contract.tasks.listBackground, input => panels.backgroundTasks(sessionRef(input.sessionId)));
  ipc.handle(contract.sessions.getSubagents, input => panels.subagents(sessionRef(input.sessionId)));
  ipc.handle(contract.sessions.getSubAgentTranscript, input => panels.transcript(sessionRef(input.transcriptRef.sessionId).hostId, input.transcriptRef.runId));
  ipc.handle(contract.sessions.liveOutput, input => observations.liveOutput(input.sessionId));
  ipc.handle(contract.sessions.readArtifact, input => files.preview(sessionRef(input.sessionId), input.artifactPath));
  ipc.on(contract.sessions.setObserved, input => {
    const validIds = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.every(id => typeof id === "string" && !!id);
    if (!isRecord(input)) return;
    if (validIds(input.observed) && validIds(input.streaming)) observations.select(input.observed, input.streaming);
  });
  ipc.handle(contract.approvals.listPending, input => approvals.list(input?.sessionId));
  ipc.handle(contract.approvals.submit, input => approvals.decide(input));
  ipc.handle(contract.agents.list, async input => visibleAgents(await rpc.request("agents.list", input ?? {})));
  function watchAgents(enabled: boolean) {
    agents = enabled;
    const request = () => orderedWatch("agents", () => rpc.request("agents.watch", { enabled }));
    if (!enabled) return rpc.stop("agents", request);
    rpc.cancelStop("agents");
    return request();
  }
  // A stop already on the wire can finish after a remount. Order requests
  // per watch, including retries, without blocking unrelated Spaces.
  const watchRequests = new Map<string, Promise<unknown>>();
  function orderedWatch<T>(key: string, request: () => Promise<T>): Promise<T> {
    const socket = connection;
    const previous = watchRequests.get(key);
    const start = () => {
      if (socket !== connection) throw new Error("服务已断开");
      return request();
    };
    const current = previous ? previous.then(start, start) : start();
    watchRequests.set(key, current);
    return current.finally(() => {
      if (watchRequests.get(key) === current) watchRequests.delete(key);
    });
  }
  function watchList(enabled: boolean) {
    list = enabled;
    const request = () => orderedWatch("spaces", () => rpc.request("spaces.watchList", { enabled }));
    if (!enabled) return rpc.stop("spaces", request);
    rpc.cancelStop("spaces");
    return request();
  }
  function observe(spaceId: string) {
    const key = "space:" + spaceId;
    rpc.cancelStop(key);
    spaces.add(spaceId);
    return orderedWatch(key, () => rpc.request("spaces.observe", { spaceId }));
  }
  function unobserve(spaceId: string) {
    const key = "space:" + spaceId;
    spaces.delete(spaceId);
    return rpc.stop(key, () => orderedWatch(key, () => rpc.request("spaces.unobserve", { spaceId })));
  }
  ipc.handle(contract.agents.watch, async enabled => visibleAgents(await watchAgents(enabled)));
  ipc.handle(contract.spaces.watchList, watchList);
  ipc.handle(contract.spaces.observe, observe);
  ipc.handle(contract.spaces.unobserve, unobserve);
  ipc.handle(contract.settings.getV4, () => settings.get());
  ipc.handle(contract.settings.updateV4, input => settings.update(input));
  ipc.handle(contract.settings.get, () => settings.legacy());
  ipc.handle(contract.settings.update, input => settings.legacy(input));
  ipc.handle(contract.plugins.setBundleEnabled, async input => {
    if (options.hello()?.state === "blocked") {
      if (input.enabled) throw new Error("恢复模式只能停用插件");
      await rpc.request("recovery.disable", { bundle: input.bundle, expectedRevision: (await rpc.request("recovery.status", {})).revision });
      return { application: "restart-required" as const, nextStep: "重启服务" };
    }
    return rpc.request("plugins.setBundleEnabled", { ...input, expectedRevision: (await rpc.request("settings.getV4", {})).revision });
  });
  ipc.handle(contract.englishLearning.setTarget, async input => {
    const state = await rpc.request("englishLearning.setTarget", input);
    await settings.changeLocal({ englishLearning: { lastSessionId: input.sessionId } });
    return state;
  });
  ipc.handle(contract.englishLearning.stopSpeech, async () => {
    const [state] = await Promise.all([rpc.request("englishLearning.stopSpeech", {}), speech.cancel()]);
    return state;
  });
  ipc.handle(contract.englishLearning.previewSpeech, () => rpc.request("englishLearning.previewSpeech", {}));
  ipc.handle(contract.hosts.activate, id => observations.activate(id));
  const forwarded = new Map<string, { host: string; generation: number; method: "sessions.unobserve" | "host.unobserve" }>();
  let renderer = 0;
  ipc.handle(contract.hosts.call, async input => {
    const { hostId, method, params } = input;
    if (method === "agents.watch" || method === "spaces.watchList")
      return orderedWatch(JSON.stringify([hostId, method]), async () => rpc.forward(input, undefined));
    if (method === "spaces.observe" || method === "spaces.unobserve")
      return orderedWatch(JSON.stringify([hostId, "spaces.observe", params.spaceId]), async () => rpc.forward(input, undefined));
    if (method === "sessions.unobserve" || method === "host.unobserve") {
      const current = forwarded.get(params.subscriptionId);
      if (current?.host === hostId && current.method === method && current.generation === params.generation)
        forwarded.delete(params.subscriptionId);
      await rpc.release(hostId, params, method);
      return null;
    }
    const socket = connection, owner = renderer;
    // Raw calls stay online-only. They may still reveal that a session was rewritten.
    switch (input.method) {
      case "sessions.page": case "sessions.tool":
        return cache.track(hostId, rpc.forward(input, undefined), result => result.snapshot);
      case "sessions.create": case "sessions.update": case "sessions.fork":
        return cache.track(hostId, rpc.forward(input, undefined), result => result);
      case "sessions.openSideChat":
        return cache.track(hostId, rpc.forward(input, undefined), result => result.session.snapshot);
    }
    const value = input.method === "sessions.observe"
      ? await cache.track(hostId, rpc.forward(input, undefined), result => result.snapshot.observation.snapshot,
        position => { if (socket === connection) void rpc.release(hostId, position).catch(() => {}); })
      : await rpc.forward(input, undefined);
    if (socket === connection && (method === "sessions.observe" || method === "host.observe") &&
        isRecord(value) && "subscriptionId" in value && "generation" in value &&
        typeof value.subscriptionId === "string" && typeof value.generation === "number") {
      const stop = method === "sessions.observe" ? "sessions.unobserve" : "host.unobserve";
      const { subscriptionId, generation } = value;
      if (owner !== renderer) void rpc.release(hostId, { subscriptionId, generation }, stop).catch(() => {});
      else forwarded.set(subscriptionId, { host: hostId, generation, method: stop });
    }
    return value;
  });
  ipc.handle(contract.hosts.preview, input => files.safePreview(input, input.artifactId));
  ipc.handle(contract.hosts.download, input => files.save(input, input.artifactId));
  ipc.handle(contract.hosts.setModel, async input => {
    const { revision } = await rpc.request("settings.getV4", {}, input.hostId);
    return rpc.request("modelConnections.applyRemote", { ...input, expectedRevision: revision });
  });

  function reset() {
    renderer++;
    approvals.clear();
    observations.select([]);
    observations.activate(null);
    if (agents) void watchAgents(false).catch(() => {});
    if (list) void watchList(false).catch(() => {});
    for (const spaceId of spaces) void unobserve(spaceId).catch(() => {});
    for (const [subscriptionId, ref] of forwarded)
      void rpc.release(ref.host, { subscriptionId, generation: ref.generation }, ref.method).catch(() => {});
    forwarded.clear();
  }
  async function recover(current: () => boolean) {
    const status = await rpc.request("recovery.status", {});
    if (!current() || !status.failure) return;
    const { pluginId, message } = status.failure;
    const buttons = ["取消", ...(pluginId ? ["停用插件并重启"] : []), ...(status.lastGoodRevision ? ["恢复上次配置并重启"] : [])];
    const { response } = await dialog.showMessageBox({ type: "error", message, buttons, cancelId: 0, defaultId: 0 });
    if (!current() || !response) return;
    const expectedRevision = status.revision;
    if (pluginId && response === 1) await rpc.request("recovery.disable", { pluginId, expectedRevision });
    else await rpc.request("recovery.rollback", { expectedRevision });
    if (current()) await relaunch();
  }
  async function connected(hello: HostHello) {
    const socket = connection, epoch = hello.epoch;
    if (hello.state === "blocked") {
      const current = () => socket === connection && options.hello()?.epoch === epoch && options.hello()?.state === "blocked";
      void recover(current).catch(e => { if (current()) dialog.showErrorBox("恢复失败", e.message); });
      return;
    }
    const position = await rpc.request("host.observe", {});
    if (socket !== connection) return;
    hostSubscription = position.subscriptionId;
    if (!observations.isOnline) observations.online(hello.epoch);
    approvals.snapshot("", position.snapshot.approvals);
    void topics.refresh().catch(error => options.log("服务器列表读取失败", { message: error.message }));
    if (agents) { await watchAgents(true); send(RUNTIME_FIXED_RENDERER_CHANNELS.agentsChanged, { type: "resync" }); }
    if (list) { await watchList(true); send(RUNTIME_FIXED_RENDERER_CHANNELS.spacesChanged, { type: "resync" }); }
    for (const spaceId of spaces) {
      await observe(spaceId);
      send(RUNTIME_FIXED_RENDERER_CHANNELS.spaceChanged, { type: "resync", spaceId });
    }
    if (restart) { restart = false; getMainWindow()?.reload(); }
  }
  function event(notification: HostEvent) {
    if (notification.subscriptionId !== hostSubscription) return observations.accept(notification);
    const value = notification.value;
    switch (value.kind) {
      case "hostEvent": {
        const { hostId, event } = value.payload;
        if (topics.owns(hostId, event)) {
          const inner = event.value;
          const key = (sessionId: string) => remoteSessionKey({ hostId, sessionId });
          if (inner.kind === "hostUploadProgress") send(HOST_IPC.uploadProgress, { ...inner.payload, sessionId: key(inner.payload.sessionId) });
          if (inner.kind === "approvals") approvals.publish(hostId, inner);
          if (inner.kind === "activity") observations.changed(key(inner.sessionId));
          if (inner.kind === "sessions-changed") observations.changed("");
        } else {
          observations.accept(event);
          const ref = forwarded.get(event.subscriptionId);
          if (!ref || ref.host !== hostId || ref.generation !== event.generation) return;
        }
        return send(HOST_IPC.event, value.payload);
      }
      case "speechReady": void speech.receive(value.payload).catch(e => options.log("speech failed", { message: e.message })); return;
      case "settingsChanged": return settings.notify(value.payload.revision, value.payload.changedNamespaces);
      case "agentsChanged":
        if (!agents) return;
        if (value.payload.type === "change") {
          const change = value.payload.change;
          if ((change.type === "removed" ? change.agentId : change.agent.id) === DEFAULT_AGENT_ID) return;
        }
        return send(RUNTIME_FIXED_RENDERER_CHANNELS.agentsChanged, value.payload);
      case "spacesChanged": if (list) send(RUNTIME_FIXED_RENDERER_CHANNELS.spacesChanged, value.payload); return;
      case "spaceChanged": if (spaces.has(value.payload.spaceId)) send(RUNTIME_FIXED_RENDERER_CHANNELS.spaceChanged, value.payload); return;
      case "harnessEvolutionChanged": return send(RUNTIME_FIXED_RENDERER_CHANNELS.harnessEvolutionChanged, value.payload);
      case "englishLearningStateChanged":
        // Settings and target changes can stop playback without a renderer stop request.
        if (value.payload.speechStatus !== "playing") void speech.cancel();
        return send(ENGLISH_LEARNING_CHANNELS.stateChanged, value.payload);
      case "hostsChanged": topics.set(value.payload); return send(HOST_IPC.changed, value.payload);
      case "hostPairingProgress": return send(HOST_IPC.pairingProgress, value.payload);
      case "hostModelProgress": return send(HOST_IPC.modelProgress, value.payload);
      case "hostHandsChanged": return send(RUNTIME_FIXED_RENDERER_CHANNELS.hostHandsChanged, value.payload);
      case "hostUploadProgress": return send(HOST_IPC.uploadProgress, value.payload);
      case "approvals": return approvals.publish("", value);
      case "activity": return observations.changed(value.sessionId);
      case "sessions-changed": return observations.changed("");
      case "resync-required": {
        const hello = options.hello();
        hostSubscription = "";
        void rpc.release("", notification, "host.unobserve").catch(() => {});
        observations.changed("", { kind: "resync-required", reason: "runtime-changed" });
        if (hello) void connected(hello).catch(error => options.log("重新订阅失败", { message: error.message }));
        return;
      }
    }
  }
  function disconnected() {
    connection++;
    watchRequests.clear();
    forwarded.clear();
    hostSubscription = "";
    observations.offline();
    topics.clear();
    panels.clear();
    approvals.clear();
    void speech.cancel();
  }
  return { requestQuickOpen, localServiceNoticeChanged, event, connected, disconnected, reset, dispose() { disconnected(); unsubscribe(); ipc.dispose(); } };
}
