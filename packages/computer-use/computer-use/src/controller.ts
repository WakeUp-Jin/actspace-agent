import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  isComputerUseAction, mapInput, sameGeometry, validateCapture, type ComputerUseMapping,
} from "./actions.js";
import {
  COMPUTER_USE_LIMITS, ComputerUseProviderError, isComputerUseMode, isComputerUsePauseReason,
  type ComputerUseBinding, type ComputerUseCaller, type ComputerUseDelivery, type ComputerUseMode,
  type ComputerUseErrorCode, type ComputerUseGeometry, type ComputerUseHostPort, type ComputerUseLiveAction,
  type ComputerUseProvider, type ComputerUseProviderEvent, type ComputerUseResult, type ComputerUseState,
  type ComputerUseTarget,
} from "./types.js";

type Grant = {
  readonly sessionId: string;
  readonly mode: ComputerUseMode;
  readonly lifetime: AbortController;
  state: ComputerUseState;
  target?: ComputerUseTarget;
  operation?: AbortController;
  closing?: Promise<void>;
  geometry?: ComputerUseGeometry;
  frame?: ComputerUseMapping & { readonly frameId: string };
};

export type ComputerUseControllerOptions = {
  readonly provider: ComputerUseProvider;
  readonly onEmergencyStop?: (sessionId: string) => void;
  /** Resolve the Host-owned Run and current eligibility. Never trust caller-supplied flags. */
  readonly authorize: ComputerUseHostPort["check"];
  readonly verifyArtifact: ComputerUseHostPort["verifyArtifact"];
};

function isLiveAction(action: unknown): action is ComputerUseLiveAction {
  return isComputerUseAction(action) && action.action !== "list_frames" && action.action !== "recall_frame";
}

function failure(code: ComputerUseErrorCode, delivery: ComputerUseDelivery = "not_sent"): ComputerUseResult {
  return { ok: false, code, delivery, retryable: delivery === "not_sent" && code === "capture_failed" };
}

function revokeReason(code: ComputerUseErrorCode): boolean {
  return code === "target_lost" || code === "emergency_stop" || code === "disconnected" || code === "timeout"
    || code === "screen_denied" || code === "input_denied" || code === "cancelled";
}

/** One Host, one current grant, at most one in-flight operation and no input queue or pixel cache. */
export class ComputerUseController {
  #current?: Grant;
  #disposed = false;
  #last?: { sessionId: string; state: ComputerUseState };
  readonly port: ComputerUseHostPort;

  constructor(private readonly options: ComputerUseControllerOptions) {
    const check: ComputerUseHostPort["check"] = (caller, action) => {
      try {
        if (this.#disposed) return "disabled";
        return options.authorize(caller, action) ?? (caller.signal.aborted ? "cancelled" : undefined);
      } catch {
        return "forbidden";
      }
    };
    this.port = Object.freeze<ComputerUseHostPort>({
      check,
      execute: (caller, action) => this.#execute(caller, action),
      verifyArtifact: async (caller, record) => {
        if (record.sessionId !== caller.sessionId || check(caller, "recall_frame")) return false;
        try {
          return await options.verifyArtifact(caller, record) && !check(caller, "recall_frame");
        } catch {
          return false;
        }
      },
    });
  }

  getState(sessionId: string): ComputerUseState {
    const grant = this.#current;
    if (grant) return grant.sessionId === sessionId ? { ...grant.state } : { status: "busy", reason: "busy" };
    return this.#last?.sessionId === sessionId ? { ...this.#last.state } : { status: "idle" };
  }

  async select(sessionId: string, mode: ComputerUseMode = "background", binding?: ComputerUseBinding): Promise<ComputerUseState> {
    if (this.#disposed) return { status: "unavailable", reason: "disabled" };
    if (!sessionId.trim()) return { status: "unavailable", reason: "forbidden" };
    if (!isComputerUseMode(mode) || (binding && mode !== "background")) return { status: "unavailable", reason: "invalid_action" };
    if (this.#current) return this.getState(sessionId);
    const grant: Grant = { sessionId, mode, lifetime: new AbortController(), state: { status: "selecting" } };
    this.#current = grant;
    const { signal } = grant.lifetime;
    try {
      // A pause may be on the same pipe read as the successful picker reply.
      let earlyPause: ComputerUseProviderEvent | undefined;
      const target = await this.options.provider.select({
        signal, mode, ...(binding ? { target: binding } : {}), onEvent: event => {
          if (!grant.target && isComputerUsePauseReason(event)) earlyPause = event;
          else this.#event(grant, event);
        },
      });
      if (signal.aborted) {
        await target.close();
      } else {
        grant.target = target;
        if (!target.identity) await this.#revoke(grant, "target_lost");
        else if (target.mode !== mode) await this.#revoke(grant, mode === "background" ? "background_unavailable" : "disconnected");
        else {
          grant.state = { status: "waiting", title: target.title.slice(0, 512), mode };
          if (earlyPause) this.#event(grant, earlyPause);
        }
      }
    } catch (error) {
      await this.#revoke(grant, ComputerUseProviderError.from(error)?.code ?? "disconnected");
    } finally {
      if (signal.aborted && this.#current === grant) this.#current = undefined;
    }
    return { ...grant.state };
  }

  pause(sessionId: string): ComputerUseState {
    const grant = this.#current;
    if (grant?.sessionId === sessionId && grant.target && !grant.lifetime.signal.aborted) this.#pause(grant, "paused");
    return this.getState(sessionId);
  }

  resume(sessionId: string): ComputerUseState {
    const grant = this.#current;
    if (grant?.sessionId === sessionId && grant.state.status === "paused" && !grant.operation) {
      grant.state = { status: "waiting", title: grant.state.title, mode: grant.mode };
    }
    return this.getState(sessionId);
  }

  async stop(sessionId: string): Promise<ComputerUseState> {
    const grant = this.#current;
    if (grant?.sessionId === sessionId) await this.#revoke(grant, "cancelled");
    return this.getState(sessionId);
  }

  /** Host disconnect, plugin unload and shutdown all use this path. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    if (this.#current) await this.#revoke(this.#current, "disconnected");
  }

  #event(grant: Grant, event: ComputerUseProviderEvent): void {
    if (this.#current !== grant || grant.lifetime.signal.aborted) return;
    if (isComputerUsePauseReason(event)) {
      if (grant.state.status === "active" || (grant.state.status === "waiting" && grant.mode === "background")) this.#pause(grant, event);
    } else {
      void this.#revoke(grant, event);
    }
  }

  #pause(grant: Grant, reason: ComputerUseErrorCode): void {
    if (grant.state.status === "paused") return;
    grant.frame = undefined;
    grant.geometry = undefined;
    grant.state = { status: "paused", title: grant.target!.title.slice(0, 512), mode: grant.mode, reason };
    grant.operation?.abort(reason);
    try { grant.target?.suspend?.(); } catch { /* A provider notification cannot undo a pause. */ }
  }

  async #revoke(grant: Grant, reason: ComputerUseErrorCode): Promise<void> {
    if (grant.lifetime.signal.aborted) return grant.closing;
    grant.state = { status: reason === "busy" ? "busy" : "idle", reason };
    this.#last = { sessionId: grant.sessionId, state: grant.state };
    grant.frame = undefined;
    grant.lifetime.abort(reason);
    if (reason === "emergency_stop") this.options.onEmergencyStop?.(grant.sessionId);
    grant.operation?.abort(reason);
    // A pending picker must also close a target that arrives after cancellation (see select()).
    if (!grant.target) return;
    grant.closing = this.#close(grant);
    await grant.closing;
  }

  async #close(grant: Grant): Promise<void> {
    try {
      await grant.target!.close();
    } catch {
      grant.state = { status: "idle", reason: "disconnected" };
      this.#last = { sessionId: grant.sessionId, state: grant.state };
    } finally {
      if (this.#current === grant) this.#current = undefined;
    }
  }

  async #execute(caller: ComputerUseCaller, action: ComputerUseLiveAction): Promise<ComputerUseResult> {
    if (!isLiveAction(action) || (action.action === "screenshot" && action.application !== undefined)) return failure("invalid_action");
    const denied = this.port.check(caller, action.action);
    if (denied) return failure(denied);
    const grant = this.#current;
    if (!grant || grant.sessionId !== caller.sessionId || !grant.target || grant.lifetime.signal.aborted) return failure("not_selected");
    if (grant.state.status === "paused") {
      const { reason } = grant.state;
      return failure(reason === "target_in_use" || reason === "background_unavailable" ? reason : "paused");
    }
    if (grant.operation) return failure("busy");
    const operation = new AbortController();
    grant.operation = operation;
    const { signal } = operation;
    const cancel = () => { void this.#revoke(grant, "cancelled"); };
    caller.signal.addEventListener("abort", cancel, { once: true });
    let delivery: ComputerUseDelivery = "not_sent";
    try {
      if ("frameId" in action) {
        if (!grant.frame || grant.frame.frameId !== action.frameId) return failure("stale_frame");
        const { frameId: _, ...input } = action;
        const mapped = mapInput(grant.frame, input);
        // Consume synchronously before any await. A failed or ambiguous send never restores a frame.
        grant.frame = undefined;
        delivery = "unknown";
        await grant.target.send({ signal, expected: grant.geometry!, action: mapped });
        delivery = "sent";
        signal.throwIfAborted();
        await delay(150, undefined, { signal });
      } else {
        grant.frame = undefined;
        if (action.action === "wait") await delay(action.ms, undefined, { signal });
      }
      signal.throwIfAborted();
      const blocked = this.port.check(caller, action.action);
      if (blocked) return failure(blocked, delivery);
      const image = await grant.target.capture({
        signal, expected: grant.geometry,
        waitForForegroundMs: grant.mode === "foreground" && grant.state.status === "waiting" ? COMPUTER_USE_LIMITS.handoffMs : 0,
      });
      signal.throwIfAborted();
      const afterCapture = this.port.check(caller, action.action);
      if (afterCapture) return failure(afterCapture, delivery);
      if (image.identity !== grant.target.identity) throw new ComputerUseProviderError("target_lost");
      validateCapture(image);
      if (grant.geometry && !sameGeometry(image.geometry, grant.geometry)) throw new ComputerUseProviderError("geometry_changed");
      const { width, height, mediaType, bytes } = image;
      const frameId = randomUUID();
      grant.geometry = Object.freeze({ ...image.geometry });
      grant.frame = { frameId, width, height, wholeWindow: true, geometry: grant.geometry };
      grant.state = { status: "active", title: grant.target.title.slice(0, 512), mode: grant.mode };
      return { ok: true, delivery, frame: { frameId, capturedAt: new Date().toISOString(), width, height, mediaType, bytes } };
    } catch (error) {
      const known = ComputerUseProviderError.from(error);
      const code = signal.aborted ? signal.reason : known?.code ?? (delivery === "unknown" ? "disconnected" : "capture_failed");
      if (delivery === "unknown" && known?.delivery) delivery = known.delivery;
      if (!signal.aborted) {
        if (revokeReason(code)) await this.#revoke(grant, code);
        else if (isComputerUsePauseReason(code)) this.#pause(grant, code);
      }
      return failure(code, delivery);
    } finally {
      caller.signal.removeEventListener("abort", cancel);
      grant.operation = undefined;
    }
  }
}
