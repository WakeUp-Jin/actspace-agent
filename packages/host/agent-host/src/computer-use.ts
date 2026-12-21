import { AsyncLocalStorage } from "node:async_hooks";
import {
  ComputerUseController, COMPUTER_USE_PLUGIN_ID, COMPUTER_USE_TOOL, type ComputerUseErrorCode,
  type ComputerUseMode, type ComputerUseProvider, type ComputerUseState,
} from "@actspace/computer-use";
import type { ServiceSettings } from "@actspace/settings";
import { connectionTable } from "./node-ports/model-connection.js";
import type { ToolImageRecord } from "@actspace/session-journal";
import type { HostToolRunScope } from "@actspace/tool-runtime";
import type { NodeArtifactStore } from "./node-ports/artifact-store.js";
import { trustedDesktop, type HostRequestContext } from "./server.js";

type Owner = { sessionId: string; connectionId: string };
type Run = Owner & {
  agentRunId: string;
  active: boolean;
  model?: string;
  images: Map<string, ToolImageRecord>;
};
type Control = "select" | "getState" | "pause" | "resume" | "stop";

/** Only the local socket can issue a new task claim. It is consumed once, in the main
 * execution chain, never persisted, and cannot be recovered from a Run or Session ID. */
export class HostComputerUse implements HostToolRunScope {
  readonly #tasks = new Map<string, Owner>();
  readonly #connections = new Set<string>();
  readonly #run = new AsyncLocalStorage<Run | undefined>();
  readonly #controller: ComputerUseController;
  #owner?: Owner;
  #checking?: { action: "select" | "resume"; cancel: AbortController };
  #disposed = false;

  constructor(provider: ComputerUseProvider, private readonly store: NodeArtifactStore,
    private readonly enabled: () => boolean, private readonly vision: (model: string) => boolean) {
    this.#controller = new ComputerUseController({
      provider,
      authorize: (caller, action) => {
        const run = this.#run.getStore();
        if (run?.agentRunId !== caller.agentRunId) return "forbidden";
        const denial = this.#denial(caller.sessionId);
        if (denial || action === "list_frames" || action === "recall_frame") return denial;
        if (this.#owner && run.connectionId !== this.#owner.connectionId) return "forbidden";
        return undefined;
      },
      verifyArtifact: async (caller, record) =>
        await store.verifyImage(caller.sessionId, record.artifact.artifactId,
          { ...record, pluginId: COMPUTER_USE_PLUGIN_ID, name: COMPUTER_USE_TOOL }) === "image/png",
    });
  }
  readonly scope: HostToolRunScope = Object.freeze({
    run: this.run.bind(this), request: this.request.bind(this),
    supplement: this.supplement.bind(this), visible: this.visible.bind(this),
  });
  get port() { return this.#controller.port; }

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
      if (this.#owner?.connectionId === id) void this.release();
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
    const abort = () => this.#revoke(run);
    input.signal.addEventListener("abort", abort, { once: true });
    try { return await this.#run.run(run, execute); }
    finally {
      run.active = false;
      run.images.clear();
      input.signal.removeEventListener("abort", abort);
    }
  }

  #revoke(run: Run) {
    run.active = false;
    if (this.#owner?.sessionId === run.sessionId && this.#owner.connectionId === run.connectionId) void this.release();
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
    const owner = this.#owner;
    // A failed picker (including a desktop lock held by another Host) never grants authority.
    // getState(owner) is busy only when the provider itself refused this selection.
    if (owner && !this.#checking) {
      const { status } = this.#controller.getState(owner.sessionId);
      if (status === "idle" || status === "busy" || status === "unavailable") this.#owner = undefined;
    }
    if (this.#owner && (this.#owner.connectionId !== context.connectionId || this.#owner.sessionId !== sessionId)) {
      return { status: "busy", reason: "busy" };
    }
    if (action === "stop") {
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
  async release() {
    const owner = this.#owner;
    this.#cancelCheck();
    if (owner) await this.#controller.stop(owner.sessionId);
    if (this.#owner === owner) this.#owner = undefined;
  }
  async dispose() {
    this.#disposed = true;
    this.#cancelCheck();
    this.#owner = undefined;
    this.#tasks.clear();
    this.#connections.clear();
    await this.#controller.dispose();
  }
}

/** The same effective facts as the Host model router. Unknown input support never grants vision. */
export function createHostComputerUse(provider: ComputerUseProvider, settings: ServiceSettings, store: NodeArtifactStore) {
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
    });
}
