import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { ServiceSettings, modelConfig, checkSecrets } from "@actspace/settings";
import { startCatalogSync } from "./catalog-sync.js";
import { acceptModelChange } from "./model-command.js";
import { createControl, ExternalListener } from "./control.js";
import { hostname } from "node:os";
import { join } from "node:path";
import { containNotification, StartupCleanupError } from "@actspace/cordis-adapter";
import { HostError, type HostRecoveryStatus, type HostRecoveryFailure } from "@actspace/shared/host-protocol";
import { HostAdmin, type AdminRequest } from "./admin.js";
import { HostAuth } from "./auth.js";
import { HostApprovalBroker } from "./approval.js";
import { HostArtifacts } from "./artifacts.js";
import { MemberFiles } from "./member-tools.js";
import type { HostConfig } from "./config.js";
import { HostLifecycle, startUploadMaintenance, type HostRuntime } from "./lifecycle.js";
import { HostLiveOutput, createToolProgressReporter } from "./live-output.js";
import { NodeArtifactStore } from "./node-ports/artifact-store.js";
import { HostObservations } from "./observation.js";
import { createHostRpc, type HostRpcOptions, type HostRpc, HostMethodRegistry } from "./rpc.js";
import { HostGateway, type HostGatewayOptions } from "./server.js";
import { HostUploads } from "./uploads.js";
import { eligibleComputerUseSession } from "./plugins/computer-use.js";
import { SerialGate } from "./storage.js";

export interface HostRuntimeInput {
  readonly computerUse?: import("./computer-use.js").HostComputerUse;
  readonly settings: ServiceSettings;
  readonly registry: HostMethodRegistry;
  ownRuntime(cleanup: () => Promise<unknown>): void;
  readonly observations: HostObservations;
  readonly reportProgress: ReturnType<typeof createToolProgressReporter>;
  readonly signal?: AbortSignal;
  readonly artifacts: NodeArtifactStore;
  readonly approvals: HostApprovalBroker;
  readonly readArtifact: NodeArtifactStore["readForSession"];
  readonly readModelArtifact: NodeArtifactStore["readForSession"];
  readonly resolveArtifact: NodeArtifactStore["resolveForSession"];
  readonly onLiveEvent: (event: import("@actspace/shared/runtime-v2").AgentLiveEvent) => void;
  readonly memberFiles: MemberFiles;
  /** 会话工作区里文件的快照（`files.reference` 的同一套检查）；`artifacts.read` 读的就是它做的快照。 */
  readonly hostArtifacts: HostArtifacts;
}

export interface LaunchOptions {
  mock?: boolean;
  programVersion?: string;
  registerRecovery?(registry: HostMethodRegistry, settings: ServiceSettings): Promise<() => void>;
  launch?: import("./config.js").ServiceLaunch;
  createComputerUseProvider?(visualCursor: () => boolean): Promise<import("@actspace/computer-use").ComputerUseProvider>;
  localToken?: string;
  replace?: boolean;
  signal?: AbortSignal;
  connected?(): boolean;
  initialize?(): Promise<void>;
  onStopped?(restart: boolean): void;
  forceExit?: () => void;
  plugins?(settings: ServiceSettings): HostRecoveryStatus["plugins"];
}

function scope(onClean?: () => Promise<void>) {
  const releases: (() => unknown | Promise<unknown>)[] = [];
  let closing: Promise<void> | undefined;
  return {
    own(release: () => unknown | Promise<unknown>) { releases.push(release); },
    close() {
      return closing ??= (async () => {
        const errors: unknown[] = [];
        for (const release of releases.splice(0).reverse()) {
          try { await release(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, "Host resource cleanup failed");
        await onClean?.();
      })();
    },
  };
}

export async function bootstrapHost(config: HostConfig, options: LaunchOptions & {
  bootRuntime(input: HostRuntimeInput): Promise<HostRuntime>;
  log(message: string): void;
}) {
  const { signal, localToken, launch = "manual" } = options;
  const desktop = launch === "desktop";
  if (desktop !== !!localToken || (options.replace && !desktop)) throw new Error("Invalid Host launch credentials");
  signal?.throwIfAborted();
  await checkSecrets(config.dataRoot);
  let adminDispatch: (request: AdminRequest) => Promise<unknown> = async () => ({ state: "starting" });
  const admin = new HostAdmin(config.dataRoot, request => adminDispatch(request), options);
  await admin.open();
  // A timeout stops waiting, not the writer. Leave an incomplete cleanup's
  // lease for the next process to reclaim only after verifying our exit.
  let releaseLease = true;
  const primary = scope(async () => { if (releaseLease) await admin.close(); }), business = scope();
  primary.own(() => admin.stopPolling());
  try {
    signal?.throwIfAborted();
    await options.initialize?.();
    const owner = admin.owner;
    config.dataRoot = owner.dataRoot;
    const settings = await ServiceSettings.open(config.dataRoot, () => admin.assertOwned());
    primary.own(() => settings.dispose());
    Object.assign(config, modelConfig(settings.current));
    primary.own(settings.prepareModels(next => {
      const projection = modelConfig(next);
      return () => Object.assign(config, projection);
    }));
    const auth = new HostAuth(join(config.dataRoot, "host-auth"), Date.now, () => admin.assertOwned());
    await auth.open();
    signal?.throwIfAborted();
    const epoch = randomUUID();
    const approvals = new HostApprovalBroker();
    let lifecycle: HostLifecycle | undefined, rpc: HostRpc | undefined, hand: HostRuntime["hand"];
    let failure: HostRecoveryFailure | undefined, restart = false, closing = false;
    const state = () => lifecycle?.state() ?? (closing ? "draining" : "blocked");
    let blockedDiagnostics: Awaited<ReturnType<HostLifecycle["diagnostics"]>> | undefined;
    let stopped = false;
    const stop = async (force = desktop) => {
      closing = true;
      if (lifecycle) await lifecycle.stop(force);
      else await primary.close();
      if (!stopped) { stopped = true; options.onStopped?.(restart); }
    };
    const scheduleStop = (force: boolean, relaunch = false) => {
      if (closing && !force) return;
      if (!closing) restart = relaunch;
      void stop(force).catch(() => options.log("Host shutdown failed"));
    };
    const observers = new HostObservations(epoch, auth.hostId);
    const controlOwnership = new SerialGate();
    primary.own(() => observers.dispose());
    const common: HostGatewayOptions = {
      auth, epoch, state, programVersion: options.programVersion, capabilities: () => ({ ...control.capabilities(), ...rpc?.capabilities() }),
      onFailure: method => options.log(`Host ${method} failed`),
      canShareTools: id => {
        try { return rpc?.registry.peerAccess?.policy(id).tools ?? false; }
        catch { return false; }
      },
      onDeviceConnected: id => hand?.deviceConnected(id),
      onDeviceDisconnected: id => hand?.deviceDisconnected(id),
      dispatch: async (method, params, context) => {
        signal?.throwIfAborted();
        // Preserve the local socket order through the asynchronous ownership check only.
        // Never queue a stop behind Session inspection or the native picker.
        if (context.localDesktop && method.startsWith("computerUse.")) await controlOwnership.run(() => admin.assertOwned());
        else await admin.assertOwned();
        if (closing && (desktop || !lifecycle || control.capabilities()[method])) throw new HostError("MAINTENANCE", "Host is not accepting new work");
        if (!context.targetHostId && control.capabilities()[method]) return control.resolve(method)(params, context);
        if (!rpc) throw new HostError("MISSING_CAPABILITY", "没有这个能力");
        return rpc.dispatch(method, params, context);
      },
    };
    const external = new ExternalListener(common, settings, desktop);
    const control = createControl({ launch, auth, epoch, state, settings, external,
      plugins: () => options.plugins?.(settings) ?? [], failure: () => failure,
      stop: relaunch => scheduleStop(desktop, relaunch) });
    primary.own(() => business.close());
    const { own } = business;
    try {
      if (desktop && !options.mock) own(await startCatalogSync(settings, options.log));
      const artifacts = new NodeArtifactStore(config.dataRoot);
      own(() => artifacts.dispose());
      const uploads = new HostUploads(join(config.dataRoot, "host-uploads"));
      await uploads.cleanup();
      let computerUse: HostRuntimeInput["computerUse"];
      let computerUseSetup: HostRpcOptions["computerUseSetup"];
      if (desktop && options.createComputerUseProvider) {
        const create = options.createComputerUseProvider;
        let native: ReturnType<typeof create> | undefined;
        const provider = () => native ??= create(() => settings.current.tools.computerUseVisualCursor ?? true);
        const enabled = () => settings.current.tools.plugins?.["computer-use"] === true;
        // Enabling the plugin exposes setup before restart, never the execution port.
        let stored: Promise<import("./computer-use-applications.js").ApplicationGrants> | undefined;
        const grants = () => stored ??= import("./computer-use-applications.js").then(({ ApplicationGrants }) =>
          new ApplicationGrants(config.dataRoot));
        computerUseSetup = {
          async permissions(request) {
            if (!enabled()) throw new HostError("FORBIDDEN", "Computer Use disabled");
            const current = await provider();
            if (!current.permissions || !enabled()) throw new HostError("MISSING_CAPABILITY", "Permissions unavailable");
            return current.permissions(request);
          },
          async reset() {
            const stop = computerUse?.release();
            await Promise.all([stop, grants().then(store => store.reset())]);
          },
        };
        if (enabled()) {
          const { createHostComputerUse } = await import("./computer-use.js");
          const controller = createHostComputerUse(await provider(), settings, artifacts, await grants(), async id => {
            if (runtime.hand?.isHandSession(id)) return false;
            return eligibleComputerUseSession(await runtime.application.inspectSession(id), id, config.dataRoot);
          });
          computerUse = controller;
          own(() => controller.dispose());
          own(settings.subscribe(() => {
            if (!enabled() || settings.current.tools.disabledTools?.includes("computer_use")) void controller.release();
          }));
        }
      }
      const reader = (model: boolean): HostRuntimeInput["readArtifact"] => async (sessionId, artifactId) => {
        try { return await uploads.readForSession(sessionId, artifactId); }
        catch (error) { if (!(error instanceof HostError) || error.kind !== "NOT_FOUND") throw error; return model && computerUse ? computerUse.readModelArtifact(sessionId, artifactId) : artifacts.readForSession(sessionId, artifactId); }
      };
      const resolveArtifact: HostRuntimeInput["resolveArtifact"] = async (sessionId, artifactId, expectedImage) => {
        if (expectedImage) {
          if (computerUse && expectedImage.pluginId === "actspace.computer-use") return computerUse.resolveImage(sessionId, artifactId, expectedImage);
          return artifacts.resolveForSession(sessionId, artifactId, expectedImage);
        }
        try { return await uploads.resolve(sessionId, artifactId); }
        catch (error) { if (!(error instanceof HostError) || error.kind !== "NOT_FOUND") throw error; return artifacts.resolveForSession(sessionId, artifactId); }
      };
      const output = new HostLiveOutput();
      const observations = observers;
      const registry = new HostMethodRegistry(observations, settings);
      registry.peerDevices = () => auth.list().flatMap(d => d.serviceHostId && !d.revoked
        ? [{ hostId: d.serviceHostId, pairingId: d.id, direction: "initiator" as const }] : []);
      own(auth.onRevoke(id => registry.peerAccess?.remove(id)));
      own(settings.subscribe(payload => observations.publish("host", { kind: "settingsChanged", payload })));
      const hostArtifacts = new HostArtifacts(uploads, artifacts);
      const memberFiles = new MemberFiles(config.dataRoot, uploads, hostArtifacts);
      signal?.throwIfAborted();
      let runtimeOwned = false;
      const runtime = await options.bootRuntime({ settings, registry, computerUse,
        ownRuntime(cleanup) { own(cleanup); runtimeOwned = true; }, observations, signal, reportProgress: createToolProgressReporter(observations), artifacts, approvals, readArtifact: reader(false), readModelArtifact: reader(true), resolveArtifact, memberFiles, hostArtifacts,
        onLiveEvent: event => {
          // Text deltas carry their live revision so an observer that replayed the output pages drops the frames those pages already held.
          const liveRevision = output.accept(event);
          const value = liveRevision === null ? event : { ...event, liveRevision };
          observations.publish(event.sessionId, { kind: "live", event: value });
        },
      });
      if (!runtimeOwned) own(() => runtime.shutdown());
      signal?.throwIfAborted();
      lifecycle = new HostLifecycle(runtime, {
        close: () => primary.close(),
        onState: state => {
          if (state !== "ready") void computerUse?.release();
          observations.publish("host", { kind: "state", state });
        }, forceExit: options.forceExit,
      });
      if (lifecycle.state() === "blocked") {
        // Preserve the diagnostic snapshot, never retain a failed business tree.
        blockedDiagnostics = await lifecycle.diagnostics();
        throw new Error("Host recovery blocked");
      }
      const { application } = runtime;
      hand = runtime.hand;
      const running = new Set<string>();
      const instance = createHostRpc({ application, config, computerUse, computerUseSetup, approvals, observations, uploads, output, registry,
        artifacts: hostArtifacts, readHandOutput: artifacts.readRangeForSession.bind(artifacts), resolveArtifact, state, runningSessions: () => [...running],
        hand, agents: runtime.agents, ...runtime.methods,
        defaultPermissionMode: () => settings.current.general.defaultPermissionMode ?? "default" });
      rpc = instance;
      own(() => instance.dispose());
      if (hand) own(hand.onToolsChanged(digest => {
        observations.publish("host", { kind: "hand-tools-changed", digest });
        registry.peerAccess?.toolsChanged();
      }));
      own(runtime.subscribeTasks(containNotification({ logger: { error: () => options.log("Task notification observer failed") } }, snapshot => {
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
        const value = { kind: "approvals" as const, sessionId, requests: approvals.list(sessionId), ...(settled ? { settled } : {}) };
        observations.publish(sessionId, value); observations.publish("host", value);
      }));
      if (lifecycle.state() === "ready") await uploads.reconcilePins(async (sessionId, submissionId) => {
        const snapshot = (await application.taskCommand({ sessionId, op: "snapshot" })).snapshot;
        return snapshot.tasks.some(task => task.submissionId === submissionId);
      });
      own(startUploadMaintenance(() => uploads.cleanup(), () => {
        lifecycle?.block();
        options.log("Host upload maintenance failed");
      }));
    } catch (error) {
      // Boot can fail before ownRuntime registers a disposer. In that case
      // closing the outer scope alone cannot establish a clean shutdown.
      if (error instanceof StartupCleanupError) {
        releaseLease = false;
        throw error;
      }
      await business.close();
      signal?.throwIfAborted();
      hand = undefined; rpc = undefined; lifecycle = undefined;
      const pluginId = error && typeof error === "object" && "pluginId" in error && typeof error.pluginId === "string" &&
        options.plugins?.(settings).some(row => row.id === error.pluginId) ? error.pluginId : undefined;
      failure = { message: "服务插件启动失败，请检查插件组合。", ...(pluginId ? { pluginId } : {}) };
      options.log(failure.message);
      if (options.registerRecovery) {
        try { primary.own(await options.registerRecovery(control, settings)); }
        catch { options.log("离线插件清单不可用"); }
      }
    }
    signal?.throwIfAborted();
    const address = launch === "systemd" ? config.listen.address : "127.0.0.1";
    const gateway = new HostGateway({ ...common, localToken, address,
      port: desktop ? 0 : config.listen.port, allowedOrigins: desktop ? [] : config.allowedOrigins, webRoot: desktop ? undefined : config.webRoot,
      ...(!desktop && config.tls ? { tls: { cert: await readFile(config.tls.cert, "utf8"), key: await readFile(config.tls.key, "utf8") } } : {}) });
    primary.own(() => gateway.close());
    const port = await gateway.listen();
    primary.own(() => external.close());
    await external.start();
    signal?.throwIfAborted();
    if (!failure) await settings.markGood();
    const timers = new Set<NodeJS.Timeout>();
    const afterAdminReply = (force: boolean) => {
      const timer = setTimeout(() => { timers.delete(timer); scheduleStop(force); }, 200);
      timers.add(timer);
    };
    primary.own(() => { for (const timer of timers) clearTimeout(timer); });
    adminDispatch = async request => {
      switch (request.command) {
        case "status": return { hostId: auth.hostId, state: state(), port, role: config.defaultModel === undefined ? "hand" : "agent",
          hostName: config.hostName ?? hostname(), listen: address, models: config.providers.reduce((n, p) => n + p.models.length, 0),
          approvals: approvals.list().length, ...((await lifecycle?.diagnostics()) ?? blockedDiagnostics ?? { diagnostics: [{ component: "startup" }] }) };
        case "pair-endpoint":
        case "pair": return external.withEndpoint(async externalAddress => {
          const endpoint = desktop ? externalAddress : { address, port };
          if (request.command === "pair-endpoint") return { endpoint };
          const expected = request.endpoint;
          if (expected && (expected.address !== endpoint?.address || expected.port !== endpoint.port))
            throw new Error("Pairing listener changed. Run pair again.");
          return { ...await auth.createPairCode(), launch, endpoint };
        });
        case "devices": return auth.list();
        case "revoke": if (!request.deviceId) throw new Error("deviceId required"); await auth.revoke(request.deviceId); return { revoked: true };
        case "replace": afterAdminReply(true); return { accepted: true };
        case "model": return acceptModelChange(settings, request);
        case "stop": afterAdminReply(desktop || !!request.force); return { state: "draining", force: request.force === true };
      }
    };
    signal?.throwIfAborted();
    const disconnect = () => scheduleStop(true);
    signal?.addEventListener("abort", disconnect, { once: true });
    primary.own(() => signal?.removeEventListener("abort", disconnect));
    admin.start();
    return { auth, address, port, epoch, owner, hostId: auth.hostId, state, stop };
  } catch (error) {
    try { await primary.close(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], "Host startup failed", { cause: error }); }
    throw error;
  }
}
