import { isDeepStrictEqual } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  COMPUTER_USE_PLUGIN_ID, COMPUTER_USE_TOOL, ComputerUseController, ComputerUseProviderError, isComputerUseAction,
  type ComputerUseCaller, type ComputerUseErrorCode, type ComputerUseHostPort, type ComputerUseMode,
  type ComputerUseProvider, type ComputerUseState,
} from "@actspace/computer-use";
import type { ToolImageRecord } from "@actspace/session-journal";
import type { ServiceSettings } from "@actspace/settings";
import type { ComputerUseDecideApplicationInput } from "@actspace/shared";
import { HostError } from "@actspace/shared/host-protocol";
import type { HostInvocation, HostToolRunScope } from "@actspace/tool-runtime";
import type { HostApprovalBroker } from "./approval.js";
import { ApplicationApprovals, type ApplicationAccess, type ApplicationGrants } from "./computer-use-applications.js";
import type { NodeArtifactStore } from "./node-ports/artifact-store.js";
import { connectionTable } from "./node-ports/model-connection.js";
import { trustedDesktop, type HostRequestContext } from "./server.js";

function rejected(code: ComputerUseErrorCode) {
  return { ok: false, code, delivery: "not_sent", retryable: false } as const;
}
function modePermits(access: ApplicationAccess, call: HostInvocation | undefined) {
  return !!call && (access === "saved" || call.mode() === "full-access" || (access === "auto-review" && call.mode() === access));
}
type Owner = { sessionId: string; connectionId: string };
type Run = Owner & {
  agentRunId: string;
  active: boolean;
  stopped?: boolean;
  model?: string;
  images: Map<string, ToolImageRecord>;
};
type Control = "select" | "getState" | "pause" | "resume" | "stop";

/** Only the local socket can issue a new task claim. It is consumed once, in the main
 * execution chain, never persisted, and cannot be recovered from a Run or Session ID. */
export class HostComputerUse implements HostToolRunScope {
  readonly #runs = new Set<Run>();
  readonly #tasks = new Map<string, Owner>();
  readonly #connections = new Set<string>();
  readonly #run = new AsyncLocalStorage<Run | undefined>();
  readonly #controller: ComputerUseController;
  readonly #invocation = new AsyncLocalStorage<HostInvocation>();
  readonly port: ComputerUseHostPort;
  #pending?: { run: Run; cancel: AbortController; withdrawal?: AbortSignal };
  #automatic?: { run: Run; access: ApplicationAccess; application: string; applicationId: string; purpose: string };
  #owner?: Owner;
  #checking?: { action: "select" | "resume"; cancel: AbortController };
  #disposed = false;

  constructor(private readonly provider: ComputerUseProvider, private readonly store: NodeArtifactStore,
    private readonly enabled: () => boolean, private readonly vision: (model: string) => boolean,
    private readonly applications?: ApplicationApprovals, private readonly eligible: (sessionId: string) => Promise<boolean> = async () => false) {
    this.#controller = new ComputerUseController({
      // Only trusted desktop connections can own this controller. Their status/stop
      // controls survive occlusion, and #watch releases the lease on disconnect.
      provider, sessionFeedback: true,
      reviewDirect: async (caller, action, title, canGuide, signal) => {
        const run = this.#run.getStore(), call = this.#call(caller);
        if (!run || !call || !this.applications || this.#pending || run.stopped || this.#denial(run.sessionId) ||
            this.#owner?.sessionId !== run.sessionId || this.#owner.connectionId !== run.connectionId ||
            !("requestDirect" in action) || !action.requestDirect || action.action === "move" ||
            !isDeepStrictEqual(action, call.args)) return "deny";
        // Keep the bound window controllable while only the originating desktop answers.
        const cancel = new AbortController();
        const withdrawal = AbortSignal.any([signal, call.signal, cancel.signal, AbortSignal.timeout(30_000)]);
        const pending = { run, cancel, withdrawal };
        this.#pending = pending;
        try {
          const choice = await this.applications.confirmDirect(call, run.connectionId, title,
            this.#automatic?.purpose ?? "Agent 请求暂时使用你的鼠标或键盘。", { action: action.action, canGuide }, withdrawal);
          if (withdrawal.aborted || this.#pending !== pending || run.stopped || this.#denial(run.sessionId)) return "deny";
          return choice;
        } catch {
          // A failed review cannot leave a native operation awaiting a decision.
          return "deny";
        } finally {
          if (this.#pending === pending) this.#pending = undefined;
        }
      },
      onEmergencyStop: sessionId => this.#stopRun(sessionId),
      authorize: (caller, action) => {
        const run = this.#run.getStore();
        if (run?.agentRunId !== caller.agentRunId) return "forbidden";
        const denial = this.#denial(caller.sessionId);
        if (denial || action === "list_frames" || action === "recall_frame") return denial;
        if (run.stopped) return "cancelled";
        if (this.#automatic && (this.#automatic.run !== run || !modePermits(this.#automatic.access, this.#call(caller)))) return "forbidden";
        if (this.#owner && run.connectionId !== this.#owner.connectionId) return "forbidden";
        return undefined;
      },
      verifyArtifact: async (caller, record) =>
        await store.verifyImage(caller.sessionId, record.artifact.artifactId,
          { ...record, pluginId: COMPUTER_USE_PLUGIN_ID, name: COMPUTER_USE_TOOL }) === "image/png",
    });
    const live = this.#controller.port;
    this.port = Object.freeze<ComputerUseHostPort>({
      ...live,
      feedback: (caller, action) => this.#pending ? Promise.resolve("busy" as const) : live.feedback!(caller, action),
      execute: (caller, action) => action.action === "screenshot" && action.application !== undefined
        ? this.#bindApplication(caller, action)
        : this.#pending ? Promise.resolve(rejected("busy")) : live.execute(caller, action),
    });
  }
  readonly scope: HostToolRunScope = Object.freeze({
    invoke: this.invoke.bind(this), run: this.run.bind(this), request: this.request.bind(this),
    supplement: this.supplement.bind(this), visible: this.visible.bind(this),
  });
  /** Only the runtime supplies the current policy and approval callback. Never accept
   * either through tool arguments. Scope costs are constant per call. */
  invoke<T>(call: HostInvocation, execute: () => Promise<T>): Promise<T> {
    if (call.pluginId !== COMPUTER_USE_PLUGIN_ID || call.name !== COMPUTER_USE_TOOL) return execute();
    return this.#invocation.run(call, execute);
  }

  #call(caller: ComputerUseCaller) {
    const call = this.#invocation.getStore();
    return call?.agentRunId === caller.agentRunId && call.sessionId === caller.sessionId && call.callId === caller.callId &&
      !call.signal.aborted ? call : undefined;
  }

  #bindApplication: ComputerUseHostPort["execute"] = async (caller, action) => {
    const denied = this.#controller.port.check(caller, action.action);
    if (denied) return rejected(denied);
    const call = this.#call(caller), run = this.#run.getStore();
    if (!run || !call || action.action !== "screenshot" || !isComputerUseAction(action) ||
        !action.application || !action.purpose || !isComputerUseAction(call.args) ||
        call.args.action !== "screenshot" || call.args.application !== action.application || call.args.purpose !== action.purpose ||
        call.args.bringToFront !== action.bringToFront)
      return rejected("forbidden");
    if (!this.applications || !this.provider.resolveApplication || !this.provider.permissions) return rejected("unsupported");
    if (this.#checking || this.#pending) return rejected("busy");
    if (this.#owner && !this.#automatic) {
      const state = this.#controller.getState(this.#owner.sessionId);
      if (state.status !== "idle" && state.status !== "unavailable" && state.status !== "busy") return rejected("busy");
      this.#owner = undefined;
    }
    if (this.#automatic && this.#automatic.run !== run) return rejected("busy");
    if (this.#automatic) {
      // A repeated app name must not open another picker or replace a target
      // while control is being handed back. Only reobserve the bound window.
      if (this.#controller.hasHandoff(run.sessionId)) {
        if (this.#automatic.application !== action.application) return rejected("paused");
        return this.#controller.port.execute(caller, { action: "screenshot" });
      }
      const state = this.#controller.getState(run.sessionId);
      if (state.status === "paused") return rejected("paused");
      if (state.status !== "waiting" && state.status !== "active") return rejected("target_lost");
      // Recheck the bound window, even if a different window of the same
      // application became visible in the meantime. No new picker or launch.
      if (this.#automatic.application === action.application) {
        return this.#controller.port.execute(caller, {
          action: "screenshot", ...(action.activity ? { activity: action.activity } : {}),
        });
      }
    }
    const cancel = new AbortController();
    const signal = AbortSignal.any([caller.signal, call.signal, cancel.signal]);
    const pending = { run, cancel };
    this.#pending = pending;
    const check = () => {
      if (signal.aborted || this.#pending !== pending || run.stopped || !run.active || this.#denial(caller.sessionId))
        throw new ComputerUseProviderError("cancelled");
    };
    try {
      if (!await this.eligible(run.sessionId)) return rejected("forbidden");
      check();
      const permissions = await this.provider.permissions();
      check();
      if (!permissions.accessibility || !permissions.screenRecording)
        return rejected(!permissions.accessibility ? "input_denied" : "screen_denied");
      let app = await this.provider.resolveApplication(action.application, signal);
      check();
      // Names and bundle identifiers may resolve to the same signed application.
      // Keep observing the original binding even when the model uses an alias.
      if (this.#automatic?.applicationId === app.id) {
        this.#pending = undefined;
        return this.#controller.port.execute(caller, {
          action: "screenshot", ...(action.activity ? { activity: action.activity } : {}),
        });
      }
      let approvedId: string | undefined;
      const openingWindow = app.needsOpen;
      if (app.needsOpen) {
        if (!this.provider.openApplication) return rejected("window_unavailable");
        const opening = await this.applications.confirmOpen(call, run.connectionId, app, action.purpose, signal);
        check();
        if (!await this.eligible(run.sessionId)) return rejected("forbidden");
        check();
        if (!modePermits(opening.access, call)) return rejected("forbidden");
        if ("approvedId" in opening) approvedId = opening.approvedId;
        const expected = app.id;
        app = await this.provider.openApplication(action.application, expected, signal, action.bringToFront);
        check();
        if (app.id !== expected || app.needsOpen) return rejected("target_lost");
      }
      const { binding, access, remember } = await this.applications.authorize(call, run.connectionId, app, action.purpose, signal, approvedId);
      check();
      if (!await this.eligible(run.sessionId)) return rejected("forbidden");
      check();
      if (!modePermits(access, call)) return rejected("forbidden");
      // Release the previous target only after the new application has been admitted.
      // No input can refer to either window while this transition is pending.
      if (this.#automatic) {
        const previous = this.#controller.getState(run.sessionId);
        if (previous.status !== "waiting" && previous.status !== "active")
          throw new ComputerUseProviderError(previous.status === "paused" ? "paused" : "target_lost");
        await this.#controller.stop(run.sessionId);
      }
      check();
      this.#owner = run;
      this.#automatic = { run, access, application: action.application, applicationId: binding.applicationId, purpose: action.purpose };
      const state = await this.#controller.select(run.sessionId, "background", binding, !openingWindow && action.bringToFront);
      check();
      if (state.status !== "waiting" && state.status !== "paused") {
        const reason = "reason" in state ? state.reason : undefined;
        throw new ComputerUseProviderError(reason ?? "target_lost");
      }
      if (!modePermits(access, call)) throw new ComputerUseProviderError("forbidden");
      if (remember) await this.applications.grants.remember(app.id);
      check();
      this.#pending = undefined;
      return await this.#controller.port.execute(caller, {
        action: "screenshot", ...(action.activity ? { activity: action.activity } : {}),
      });
    } catch (err) {
      const code = ComputerUseProviderError.from(err)?.code ?? "forbidden";
      if (code === "forbidden" || code === "cancelled") run.stopped = true;
      if (this.#pending === pending && this.#automatic?.run === run) await this.release();
      return rejected(code);
    } finally {
      if (this.#pending === pending) this.#pending = undefined;
    }
  };

  preview(context: HostRequestContext, sessionId: string, requestId: string) {
    if (!trustedDesktop(context) || !this.#pending || this.#pending.cancel.signal.aborted || this.#pending.withdrawal?.aborted || !this.enabled()) return null;
    return this.applications?.preview(context.connectionId, sessionId, requestId) ?? null;
  }

  decide(context: HostRequestContext, input: ComputerUseDecideApplicationInput, broker: HostApprovalBroker) {
    if (!this.applications || !this.preview(context, input.sessionId, input.requestId))
      throw new HostError("CONFLICT", "No active local application request");
    this.applications.decide(context.connectionId, input, broker);
  }

  #denial(sessionId: string): ComputerUseErrorCode | undefined {
    const run = this.#run.getStore();
    if (!run?.active || run.sessionId !== sessionId || !this.#connections.has(run.connectionId)) return "forbidden";
    if (this.#disposed || !this.enabled()) return "disabled";
    if (!run.model || !this.vision(run.model)) return "vision_required";
    return undefined;
  }

  #watch(context: HostRequestContext) {
    const id = context.connectionId;
    if (this.#connections.has(id)) return;
    this.#connections.add(id);
    context.onClose(() => {
      this.#connections.delete(id);
      for (const [key, task] of this.#tasks) if (task.connectionId === id) this.#tasks.delete(key);
      if (this.#owner?.connectionId === id || this.#pending?.run.connectionId === id) void this.release();
    });
  }

  admit(context: HostRequestContext, sessionId: string) {
    if (!trustedDesktop(context) || this.#disposed || !this.enabled()) return;
    this.#watch(context);
    return (taskId: string) => {
      if (!this.#connections.has(context.connectionId)) return;
      // Bounded even if pending tasks are repeatedly cancelled without ever starting.
      if (this.#tasks.size >= 1024) this.#tasks.delete(this.#tasks.keys().next().value!);
      this.#tasks.set(taskId, { sessionId, connectionId: context.connectionId });
    };
  }

  async run<T>(input: Parameters<HostToolRunScope["run"]>[0], execute: () => Promise<T>): Promise<T> {
    const owner = this.#tasks.get(input.taskId);
    this.#tasks.delete(input.taskId);
    if (!owner || !input.main || owner.sessionId !== input.sessionId || input.signal.aborted) return this.#run.run(undefined, execute);
    const run: Run = { ...owner, agentRunId: input.agentRunId, active: true, images: new Map() };
    this.#runs.add(run);
    const abort = () => this.#revoke(run);
    input.signal.addEventListener("abort", abort, { once: true });
    try { return await this.#run.run(run, execute); }
    finally {
      this.#runs.delete(run);
      run.active = false;
      run.images.clear();
      if (this.#automatic?.run === run || this.#pending?.run === run) await this.release();
      input.signal.removeEventListener("abort", abort);
    }
  }

  #revoke(run: Run) {
    run.active = false;
    if (this.#pending?.run === run || (this.#owner?.sessionId === run.sessionId && this.#owner.connectionId === run.connectionId)) void this.release();
  }

  supplement(taskIds: readonly string[]) {
    const run = this.#run.getStore();
    for (const id of taskIds) {
      const task = this.#tasks.get(id);
      this.#tasks.delete(id);
      if (run && (task?.sessionId !== run.sessionId || task.connectionId !== run.connectionId)) this.#revoke(run);
    }
  }

  request(input: Parameters<HostToolRunScope["request"]>[0]) {
    const run = this.#run.getStore();
    if (!run || input.sessionId !== run.sessionId || input.agentRunId !== run.agentRunId) return;
    run.images.clear();
    run.model = input.mode === "agent" && input.routeId === "default" ? input.model : undefined;
  }

  visible(sessionId: string, name: string) {
    return name !== COMPUTER_USE_TOOL || !this.#denial(sessionId);
  }

  async resolveImage(sessionId: string, id: string, record: ToolImageRecord) {
    const run = this.#run.getStore();
    if (!run || this.#denial(sessionId) || record.kind !== "capture" || record.pluginId !== COMPUTER_USE_PLUGIN_ID ||
        record.name !== COMPUTER_USE_TOOL || record.artifact.mediaType !== "image/png") throw new Error("Image unavailable");
    const mediaType = await this.store.verifyImage(sessionId, id, record);
    if (this.#denial(sessionId)) throw new Error("Image unavailable");
    run.images.set(id, record);
    return { path: "", mediaType };
  }

  async readModelArtifact(sessionId: string, id: string) {
    const record = this.#run.getStore()?.images.get(id);
    const file = await this.store.readForSession(sessionId, id, record);
    if (record && this.#denial(sessionId)) throw new Error("Image unavailable");
    return file;
  }

  async control(action: Control, context: HostRequestContext, sessionId: string,
    inspect: (signal: AbortSignal) => Promise<string>, mode?: ComputerUseMode): Promise<ComputerUseState> {
    if (!trustedDesktop(context)) return { status: "unavailable", reason: "forbidden" };
    if (this.#disposed || !this.enabled()) return { status: "unavailable", reason: "disabled" };
    this.#watch(context);
    if (!this.#connections.has(context.connectionId)) return { status: "unavailable", reason: "disconnected" };
    const pending = this.#pending;
    if (pending && !pending.withdrawal) {
      if (pending.run.sessionId !== sessionId || pending.run.connectionId !== context.connectionId) return { status: "busy", reason: "busy" };
      // Before approval there is no window or emergency shortcut. The approval
      // card is the only prompt, and cancelling the turn cancels this request.
      if (action === "getState" && !this.#owner) return { status: "idle" };
      if (action !== "stop") return { status: "selecting" };
    }
    const owner = this.#owner;
    // A failed picker (including a desktop lock held by another Host) never grants authority.
    // getState(owner) is busy only when the provider itself refused this selection.
    if (owner && !this.#checking && !this.#automatic) {
      const { status } = this.#controller.getState(owner.sessionId);
      if (status === "idle" || status === "busy" || status === "unavailable") this.#owner = undefined;
    }
    if (this.#owner && (this.#owner.connectionId !== context.connectionId || this.#owner.sessionId !== sessionId)) {
      return { status: "busy", reason: "busy" };
    }
    if (action === "stop") {
      if (!pending && !this.#owner) this.#stopRun(sessionId);
      await this.release();
      return this.#controller.getState(sessionId);
    }
    if (action === "pause" && this.#checking?.action === "resume") this.#cancelCheck();
    if (this.#checking?.action === "select") return { status: "selecting" };
    if (action === "pause" || action === "getState") return this.#controller[action](sessionId);
    const state = this.#controller.getState(sessionId);
    if (this.#checking || (action === "select" ? this.#owner : state.status !== "paused")) return state;

    // Reserve the single picker before any Session or Harness I/O. Only this exact check
    // can enter the controller, even if another selection later uses the same Session.
    const cancel = new AbortController();
    const check = this.#checking = { action, cancel };
    if (action === "select") this.#owner = { sessionId, connectionId: context.connectionId };
    const timeout = setTimeout(() => cancel.abort("timeout"), 30_000);
    timeout.unref();
    try {
      const cancelled = new Promise<undefined>(resolve => cancel.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      const model = await Promise.race([inspect(cancel.signal), cancelled]);
      if (this.#checking !== check || this.#disposed || !this.enabled() || !this.#connections.has(context.connectionId)) {
        return { status: "idle", reason: "cancelled" };
      }
      if (cancel.signal.aborted) return state.status === "paused" ? { ...state, reason: "timeout" }
        : { status: "idle", reason: "timeout" };
      if (!model || !this.vision(model)) return state.status === "paused" ? { ...state, reason: "vision_required" }
        : { status: "unavailable", reason: "vision_required" };
      this.#checking = undefined;
      return action === "select" ? this.#controller.select(sessionId, mode) : this.#controller.resume(sessionId);
    } finally {
      clearTimeout(timeout);
      if (this.#checking === check) {
        this.#checking = undefined;
        if (action === "select") this.#owner = undefined;
      }
    }
  }

  #cancelCheck() {
    this.#checking?.cancel.abort("cancelled");
    this.#checking = undefined;
  }
  // A stop covers this turn, including a future bind and an outstanding approval.
  // Historical frame reads remain available. A fresh user task starts a new claim.
  #stopRun(sessionId: string) {
    for (const run of this.#runs) if (run.sessionId === sessionId) run.stopped = true;
    if (this.#pending?.run.sessionId === sessionId) this.#pending.cancel.abort();
  }
  #cancelApplication() {
    this.#pending?.cancel.abort();
    this.#pending = undefined;
    this.#automatic = undefined;
  }
  async release() {
    const sessionId = this.#pending?.run.sessionId ?? this.#owner?.sessionId;
    if (sessionId) this.#stopRun(sessionId);
    this.#cancelApplication();
    const owner = this.#owner;
    this.#cancelCheck();
    if (owner) await this.#controller.stop(owner.sessionId);
    if (this.#owner === owner) this.#owner = undefined;
  }
  async dispose() {
    this.#disposed = true;
    this.#cancelApplication();
    this.#cancelCheck();
    this.#owner = undefined;
    this.#tasks.clear();
    this.#connections.clear();
    await this.#controller.dispose();
  }
}

/** The same effective facts as the Host model router. Unknown input support never grants vision. */
export function createHostComputerUse(provider: ComputerUseProvider, settings: ServiceSettings, store: NodeArtifactStore,
  grants?: ApplicationGrants, eligible?: (sessionId: string) => Promise<boolean>) {
  let snapshot: typeof settings.current | undefined;
  let catalog: typeof settings.modelCatalog;
  let table: ReturnType<typeof connectionTable> | undefined;
  return new HostComputerUse(provider, store,
    () => settings.current.tools.plugins?.["computer-use"] === true && !settings.current.tools.disabledTools?.includes(COMPUTER_USE_TOOL),
    model => {
      if (!table || snapshot !== settings.current || catalog !== settings.modelCatalog) {
        snapshot = settings.current;
        catalog = settings.modelCatalog;
        table = connectionTable(snapshot, id => settings.read("connection", id), catalog);
      }
      const entry = table.resolve(model);
      return !!entry && table.factsOf(entry)?.modelFacts.input?.includes("image") === true;
    }, grants ? new ApplicationApprovals(grants) : undefined, eligible);
}
