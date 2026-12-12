import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { containNotification } from "@actspace/cordis-adapter";
import { HostError } from "@actspace/shared/host-protocol";
import { HostAdmin, type AdminRequest } from "./admin.js";
import { HostAuth } from "./auth.js";
import { HostApprovalBroker } from "./approval.js";
import { HostArtifacts } from "./artifacts.js";
import { HostDesk } from "./desk.js";
import { HostSpaceMembers } from "./received.js";
import type { HostConfig } from "./config.js";
import { HostLifecycle, startUploadMaintenance, type HostRuntime } from "./lifecycle.js";
import { HostLiveOutput } from "./live-output.js";
import { NodeArtifactStore } from "./node-ports/artifact-store.js";
import { HostObservations } from "./observation.js";
import { HostRpc, type HostModelWriter } from "./rpc.js";
import { HostGateway } from "./server.js";
import { HostUploads } from "./uploads.js";

export interface HostRuntimeInput {
  readonly artifacts: NodeArtifactStore;
  readonly approvals: HostApprovalBroker;
  readonly readArtifact: NodeArtifactStore["readForSession"];
  readonly resolveArtifact: NodeArtifactStore["resolveForSession"];
  readonly onLiveEvent: (event: { readonly sessionId: string; readonly kind: string }) => void;
  /** 反向通道和每轮 Space 上下文：服务器上的 Space 工具经它向电脑要结果（`desk.*`）。 */
  readonly desk: HostDesk;
  /** 会话工作区里文件的快照（`files.reference` 的同一套检查）；`artifacts.read` 读的就是它做的快照。 */
  readonly hostArtifacts: HostArtifacts;
}

/** Transport resources belong to Host; the injected callback owns Runtime assembly. */
export async function bootstrapHost(config: HostConfig, options: {
  bootRuntime(input: HostRuntimeInput): Promise<HostRuntime>;
  forceExit?: () => void;
  log(message: string): void;
  /** `host.setModel` 写配置的实现；不给就不提供这个方法（见 `HostModelWriter`）。 */
  modelWriter?: HostModelWriter;
}) {
  const releases: (() => unknown | Promise<unknown>)[] = [];
  const own = (release: () => unknown | Promise<unknown>) => {
    let result: Promise<unknown> | undefined;
    const once = () => result ??= Promise.resolve().then(release);
    releases.push(once);
    return once;
  };
  const releaseAll = async () => {
    const errors: unknown[] = [];
    for (const release of releases.slice().reverse()) {
      try { await release(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Host resource cleanup failed");
  };
  let adminDispatch: (request: AdminRequest) => Promise<unknown> = async () => ({ state: "starting" });
  const admin = new HostAdmin(config.dataRoot, request => adminDispatch(request));
  // A failed open does not own a foreign admin lock.
  await admin.open();
  own(() => admin.close());
  try {
    const artifacts = new NodeArtifactStore(config.dataRoot);
    own(() => artifacts.dispose());
    const approvals = new HostApprovalBroker();
    const auth = new HostAuth(join(config.dataRoot, "host-auth"), Date.now, () => admin.assertOwned());
    await auth.open();
    const uploads = new HostUploads(join(config.dataRoot, "host-uploads"));
    await uploads.cleanup();
    const readArtifact: HostRuntimeInput["readArtifact"] = async (sessionId, artifactId) => {
      try { return await uploads.readForSession(sessionId, artifactId); }
      catch (error) { if (!(error instanceof HostError) || error.kind !== "NOT_FOUND") throw error; return artifacts.readForSession(sessionId, artifactId); }
    };
    const resolveArtifact: HostRuntimeInput["resolveArtifact"] = async (sessionId, artifactId) => {
      try { return await uploads.resolve(sessionId, artifactId); }
      catch (error) { if (!(error instanceof HostError) || error.kind !== "NOT_FOUND") throw error; return artifacts.resolveForSession(sessionId, artifactId); }
    };
    let lifecycle: HostLifecycle | undefined;
    let rpc: HostRpc | undefined;
    let hand: HostRuntime["hand"];
    const gateway = new HostGateway({ auth, address: config.listen.address, port: config.listen.port,
      ...(config.tls ? { tls: { cert: await readFile(config.tls.cert, "utf8"), key: await readFile(config.tls.key, "utf8") } } : {}),
      allowedOrigins: config.allowedOrigins, ...(config.webRoot ? { webRoot: config.webRoot } : {}), state: () => lifecycle?.state() ?? "blocked",
      onFailure: (method, error) => options.log(`Host ${method} failed: ${String(error)}`),
      onDeviceConnected: deviceId => hand?.deviceConnected(deviceId),
      onDeviceDisconnected: deviceId => hand?.deviceDisconnected(deviceId),
      dispatch: async (method, params, context) => {
        await admin.assertOwned();
        if (!rpc) throw new Error("Host starting");
        return rpc.dispatch(method, params, context);
      },
    });
    own(() => gateway.close());
    const output = new HostLiveOutput();
    const observations = new HostObservations(gateway.epoch);
    own(() => observations.dispose());
    // 创建提前到 Harness 启动前：服务器上的插件要用它们（Host 端口），rpc 也用同一份。
    const hostArtifacts = new HostArtifacts(uploads, artifacts);
    const desk = new HostDesk({ online: () => observations.hasSubscribers("host"), publish: calls => observations.publish("host", { kind: "desk-calls", calls }) });
    own(() => desk.dispose());
    const spaceMembers = new HostSpaceMembers(join(config.dataRoot, "host-space-members"));
    const runtime = await options.bootRuntime({ artifacts, approvals, readArtifact, resolveArtifact, desk, hostArtifacts,
      onLiveEvent: event => {
        // Text deltas carry their live revision so an observer that replayed the output pages drops the frames those pages already held.
        const liveRevision = output.accept(event);
        observations.publish(event.sessionId, { kind: "live", event: liveRevision === null ? event : { ...event, liveRevision } });
      },
    });
    const shutdown = own(() => runtime.shutdown());
    let stopMaintenance = async () => {};
    lifecycle = new HostLifecycle(runtime, {
      shutdown,
      beforeShutdown: () => stopMaintenance(), close: releaseAll,
      onState: state => observations.publish("host", { kind: "state", state }), forceExit: options.forceExit,
    });
    const { application } = runtime;
    hand = runtime.hand;
    // Session lists observe the host topic only; run state is otherwise published per session.
    const running = new Set<string>();
    const stopTimers = new Set<ReturnType<typeof setTimeout>>();
    // 管理命令和 `host.setModel` 都在回复发出 200ms 后才开始停机，不然关闭连接会把还没发出的回复一起丢掉。
    const scheduleStop = (force?: boolean) => {
      const timer = setTimeout(() => {
        stopTimers.delete(timer);
        void lifecycle.stop(force).catch(error => options.log(`Host shutdown failed: ${String(error)}`));
      }, 200);
      stopTimers.add(timer);
    };
    // 「空闲」的三个来源；手的工具调用由 rpc 自己数。
    const busy = async () => {
      let background = 0;
      for (const session of await application.listSessions()) if (await runtime.backgroundTask(session.sessionId)) background++;
      return { runs: running.size, subagents: runtime.activeSubagents(), background };
    };
    rpc = new HostRpc({ application, config, approvals, observations, uploads, output, ...(options.modelWriter ? { modelWriter: options.modelWriter, busy, scheduleStop: () => scheduleStop() } : {}), artifacts: hostArtifacts, desk, spaceMembers, state: () => lifecycle.state(), runningSessions: () => [...running], ...(hand ? { hand } : {}), ...(runtime.agents ? { agents: runtime.agents } : {}) });
    if (hand) own(hand.onToolsChanged(digest => observations.publish("host", { kind: "hand-tools-changed", digest })));
    own(runtime.subscribeTasks(containNotification({ logger: { error: (_message, error) => options.log(`Task notification observer failed: ${String(error)}`) } }, snapshot => {
      for (const run of snapshot.runs) if (run.state !== "running") output.clear(snapshot.sessionId, run.runId);
      observations.publish(snapshot.sessionId, { kind: "tasks", snapshot });
      const active = snapshot.runs.some(run => run.state === "running");
      if (active !== running.has(snapshot.sessionId)) {
        if (active) running.add(snapshot.sessionId); else running.delete(snapshot.sessionId);
        observations.publish("host", { kind: "activity", sessionId: snapshot.sessionId, running: active });
      }
      observations.publish("host", { kind: "sessions-changed" });
    })));
    own(application.subscribeSessionProjection(update => {
      if (update.event.type === "assistant/message") {
        const messageId = (update.event.data as { messageId?: unknown } | null)?.messageId;
        if (typeof messageId === "string") output.settle(update.sessionId, messageId);
      }
      observations.publish(update.sessionId, { kind: "projection", update });
      observations.publish("host", { kind: "sessions-changed" });
    }));
    own(approvals.subscribe((sessionId, settled) => {
      const value = { kind: "approvals", sessionId, requests: approvals.list(sessionId), ...(settled ? { settled } : {}) };
      observations.publish(sessionId, value); observations.publish("host", value);
    }));
    if (lifecycle.state() === "ready") await uploads.reconcilePins(async (sessionId, submissionId) => {
      const snapshot = (await application.taskCommand({ sessionId, op: "snapshot" })).snapshot;
      return snapshot.tasks.some(task => task.submissionId === submissionId);
    });
    const port = await gateway.listen();
    stopMaintenance = startUploadMaintenance(() => uploads.cleanup(), () => {
      lifecycle.block();
      options.log("Host upload maintenance failed; inspect storage and restart.");
    });
    own(stopMaintenance);
    own(() => { for (const timer of stopTimers) clearTimeout(timer); });
    const handle = { auth, port, hostId: auth.hostId, application, state: () => lifecycle.state(), stop: (force = false) => lifecycle.stop(force) };
    adminDispatch = async request => {
      switch (request.command) {
        case "status": return { hostId: auth.hostId, state: lifecycle.state(), port, role: config.providers.length ? "agent" : "hand", hostName: config.hostName ?? hostname(), listen: config.listen.address, models: config.providers.reduce((count, provider) => count + provider.models.length, 0), approvals: approvals.list().length, ...await lifecycle.diagnostics() };
        case "pair": return auth.createPairCode();
        case "devices": return auth.list();
        case "revoke": if (!request.deviceId) throw new Error("deviceId required"); await auth.revoke(request.deviceId); return { revoked: true };
        case "stop": scheduleStop(request.force); return { state: "draining", force: request.force === true };
      }
    };
    admin.start();
    return handle;
  } catch (error) {
    try { await releaseAll(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], "Host startup failed", { cause: error }); }
    throw error;
  }
}
