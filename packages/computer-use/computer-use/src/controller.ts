import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  computerUseScreenPoint, isComputerUseAction, isFeedbackAction, mapFeedback, mapInput, sameGeometry, validateCapture, type ComputerUseMapping,
} from "./actions.js";
import {
  COMPUTER_USE_LIMITS, ComputerUseProviderError, isComputerUseMode, isComputerUsePauseReason,
  type ComputerUseFeedback, type ComputerUseBinding, type ComputerUseCaller, type ComputerUseDelivery, type ComputerUseMode,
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
  handoff?: { ready: Promise<void>; wake: () => void; waiting?: boolean };
  lastIndependent?: string;
  occluded?: boolean;
  overlayHidden?: boolean;
  geometry?: ComputerUseGeometry;
  frame?: ComputerUseMapping & { readonly frameId: string };
};

export type ComputerUseControllerOptions = {
  readonly provider: ComputerUseProvider;
  readonly sessionFeedback?: boolean;
  readonly reviewDirect?: (caller: ComputerUseCaller, action: ComputerUseLiveAction, title: string,
    canGuide: boolean, signal: AbortSignal) => Promise<"direct-once" | "guide" | "deny">;
  readonly onEmergencyStop?: (sessionId: string) => void;
  /** Resolve the Host-owned Run and current eligibility. Never trust caller-supplied flags. */
  readonly authorize: ComputerUseHostPort["check"];
  readonly verifyArtifact: ComputerUseHostPort["verifyArtifact"];
};

function isLiveAction(action: unknown): action is ComputerUseLiveAction {
  return isComputerUseAction(action) && !isFeedbackAction(action) && action.action !== "list_frames" && action.action !== "recall_frame";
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
      feedback: (caller, action) => this.#feedback(caller, action),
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

  hasHandoff(sessionId: string): boolean {
    return this.#current?.sessionId === sessionId && !!this.#current.handoff;
  }

  getState(sessionId: string): ComputerUseState {
    const grant = this.#current;
    if (grant) return grant.sessionId === sessionId ? { ...grant.state } : { status: "busy", reason: "busy" };
    return this.#last?.sessionId === sessionId ? { ...this.#last.state } : { status: "idle" };
  }

  async select(sessionId: string, mode: ComputerUseMode = "background", binding?: ComputerUseBinding, bringToFront = false): Promise<ComputerUseState> {
    if (this.#disposed) return { status: "unavailable", reason: "disabled" };
    if (!sessionId.trim()) return { status: "unavailable", reason: "forbidden" };
    if (!isComputerUseMode(mode) || (binding && mode !== "background") || (bringToFront && !binding)) return { status: "unavailable", reason: "invalid_action" };
    if (this.#current) return this.getState(sessionId);
    const grant: Grant = { sessionId, mode, lifetime: new AbortController(), state: { status: "selecting" } };
    this.#current = grant;
    const { signal } = grant.lifetime;
    try {
      // A pause may be on the same pipe read as the successful picker reply.
      let earlyPause: ComputerUseProviderEvent | undefined;
      const target = await this.options.provider.select({
        signal, mode, ...(binding ? { target: binding } : {}),
        ...(bringToFront ? { bringToFront: true } : {}),
        ...(this.options.sessionFeedback && mode === "background" ? { sessionFeedback: true } : {}),
        onResume: () => {
          if (this.#current === grant && grant.handoff && !signal.aborted) this.resume(sessionId);
        },
        onEvent: event => {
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
    if (grant?.sessionId === sessionId && grant.state.status === "paused" && (!grant.operation || grant.handoff)) {
      grant.target?.resume?.();
      grant.handoff?.wake();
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
    grant.lastIndependent = undefined;
    // A background visibility failure invalidates input, not the binding.
    // Never suspend the helper or create a handoff for a transient cover.
    if (reason === "occluded" && grant.mode === "background") {
      grant.occluded = true;
      grant.operation?.abort(reason);
      return;
    }
    grant.occluded = false;
    if (grant.target?.resume && grant.mode === "background" && (reason === "paused" || reason === "target_in_use")) {
      let wake!: () => void;
      const ready = new Promise<void>(resolve => { wake = resolve; });
      grant.handoff?.wake();
      grant.handoff = { ready, wake, waiting: grant.handoff?.waiting };
    }
    grant.geometry = undefined;
    grant.state = { status: "paused", title: grant.target!.title.slice(0, 512), mode: grant.mode, reason };
    grant.operation?.abort(reason);
    try { grant.target?.suspend?.(reason); } catch { /* A provider notification cannot undo a pause. */ }
  }

  async #revoke(grant: Grant, reason: ComputerUseErrorCode): Promise<void> {
    if (grant.lifetime.signal.aborted) return grant.closing;
    grant.state = { status: reason === "busy" ? "busy" : "idle", reason };
    this.#last = { sessionId: grant.sessionId, state: grant.state };
    grant.frame = undefined;
    grant.handoff?.wake();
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

  async #feedback(caller: ComputerUseCaller, action: ComputerUseFeedback): Promise<ComputerUseErrorCode | undefined> {
    if (!isComputerUseAction(action) || !isFeedbackAction(action)) return "invalid_action";
    const denied = this.port.check(caller, action.action);
    if (denied) return denied;
    const grant = this.#current;
    if (!grant?.target || grant.sessionId !== caller.sessionId || grant.lifetime.signal.aborted) return "not_selected";
    if (grant.state.status === "paused") return "paused";
    if (grant.operation || grant.handoff?.waiting) return "busy";
    if (!grant.frame || grant.frame.frameId !== action.frameId) return "stale_frame";
    if (grant.occluded || grant.overlayHidden || !grant.target.feedback) return "feedback_unavailable";
    const operation = new AbortController();
    grant.operation = operation;
    const signal = AbortSignal.any([operation.signal, caller.signal, grant.lifetime.signal]);
    try {
      await grant.target.feedback({ expected: grant.frame.geometry, feedback: mapFeedback(grant.frame, action), signal });
      return signal.aborted ? "cancelled" : this.port.check(caller, action.action);
    } catch (error) {
      if (signal.aborted) return "cancelled";
      const code = ComputerUseProviderError.from(error)?.code ?? "disconnected";
      if (revokeReason(code)) await this.#revoke(grant, code);
      else if (code === "geometry_changed" || code === "stale_frame") grant.frame = undefined;
      else if (code !== "occluded" && isComputerUsePauseReason(code)) this.#pause(grant, code);
      return code === "occluded" ? "feedback_unavailable" : code;
    } finally {
      grant.operation = undefined;
    }
  }

  async #execute(caller: ComputerUseCaller, action: ComputerUseLiveAction): Promise<ComputerUseResult> {
    const grant = this.#current;
    if (!grant || grant.sessionId !== caller.sessionId || !isLiveAction(action)) return this.#attempt(caller, action);
    const denied = this.port.check(caller, action.action);
    if (denied) return failure(denied);
    if (grant.operation || grant.handoff?.waiting) return failure("busy");
    let result: ComputerUseResult | undefined;
    if (!grant.handoff) {
      const first = await this.#attempt(caller, action);
      result = first;
      // At most one extra observation of the same live target. Never retry the input.
      if (first.refresh && !grant.handoff && this.#current === grant && !grant.lifetime.signal.aborted) {
        const image = await this.#attempt(caller, { action: "screenshot" });
        result = image.ok ? { ...image, interrupted: first.delivery, refreshed: true } : failure(image.code, first.delivery);
      }
    }
    // Pause can arrive during an action, between tool calls or while the model
    // is thinking. Only a fresh observation can cross the handoff boundary.
    while (grant.handoff && !grant.lifetime.signal.aborted) {
      const hold = grant.handoff;
      hold.waiting = true;
      const cancel = () => { void this.#revoke(grant, "cancelled"); };
      const timer = setTimeout(() => { void this.#revoke(grant, "timeout"); }, 120_000);
      timer.unref();
      caller.signal.addEventListener("abort", cancel, { once: true });
      if (caller.signal.aborted) cancel();
      try { await hold.ready; } finally {
        clearTimeout(timer);
        caller.signal.removeEventListener("abort", cancel);
      }
      if (grant !== this.#current || grant.lifetime.signal.aborted) {
        return failure(grant.lifetime.signal.reason ?? "cancelled", result?.delivery);
      }
      if (hold !== grant.handoff) continue;
      grant.handoff = undefined;
      const interrupted = result?.ok ? result.interrupted ?? result.delivery : result?.delivery ?? "not_sent";
      const image = await this.#attempt(caller, { action: "screenshot" });
      result = image.ok ? { ...image, interrupted } : failure(image.code, interrupted);
    }
    return result ?? failure("cancelled");
  }

  async #attempt(caller: ComputerUseCaller, action: ComputerUseLiveAction): Promise<ComputerUseResult & { refresh?: true }> {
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
    if (action.action === "screenshot" && action.caption && (grant.occluded || grant.overlayHidden)) return failure("feedback_unavailable");
    if (action.action === "screenshot" && action.caption && !grant.frame) return failure("stale_frame");
    const operation = new AbortController();
    grant.operation = operation;
    const { signal } = operation;
    const cancel = () => { void this.#revoke(grant, "cancelled"); };
    caller.signal.addEventListener("abort", cancel, { once: true });
    let delivery: ComputerUseDelivery = "not_sent";
    let guided = false;
    try {
      if ("frameId" in action) {
        if (!grant.frame || grant.frame.frameId !== action.frameId) return failure("stale_frame");
        if (grant.occluded || (grant.overlayHidden && (action.action === "guide" || action.action === "preview" ||
            ("requestDirect" in action && action.requestDirect)))) return failure("feedback_unavailable");
        const frame = grant.frame, expected = grant.geometry!;
        const last = grant.lastIndependent;
        grant.lastIndependent = undefined;
        if (action.action === "guide" || action.action === "preview") {
          if (!grant.target.present) return failure("unsupported");
          const point = computerUseScreenPoint(frame, action);
          grant.frame = undefined;
          await grant.target.present({ signal, expected, kind: action.action, point });
        } else {
          const { frameId: _, requestDirect, ...input } = action;
          const mapped = mapInput(frame, input);
          // Keep the content of typed text out of the grant. Sort keys because
          // object member order has no meaning in a tool call.
          const fingerprint = createHash("sha256").update(JSON.stringify(mapped, [
            "action", "button", "count", "deltaX", "deltaY", "from", "to", "x", "y", "key", "text",
          ])).digest("hex");
          if (requestDirect) {
            const review = this.options.reviewDirect;
            if (grant.mode !== "background" || last !== fingerprint || !grant.target.prepareDirect || !review) {
              return failure("forbidden");
            }
            grant.frame = undefined;
            const pending = await grant.target.prepareDirect({ signal, expected, action: mapped });
            signal.throwIfAborted();
            const canGuide = pending.canGuide && action.action === "click";
            const choice = await review(caller, action, grant.target.title, canGuide, signal);
            signal.throwIfAborted();
            if ((choice !== "direct-once" && !(choice === "guide" && canGuide)) || this.port.check(caller, action.action)) {
              await this.#revoke(grant, "cancelled");
              return failure("cancelled");
            }
            guided = choice === "guide";
            delivery = guided ? "not_sent" : "unknown";
            await pending.commit(choice);
          } else {
            grant.frame = undefined;
            delivery = "unknown";
            await grant.target.send({ signal, expected, action: mapped });
            if (grant.mode === "background" && !signal.aborted) grant.lastIndependent = fingerprint;
          }
          delivery = guided ? "not_sent" : "sent";
        }
        signal.throwIfAborted();
        // The native provider samples the target after dispatch. No extra fixed delay here.
      } else {
        grant.frame = undefined;
        if (action.action === "wait") await delay(action.ms, undefined, { signal });
      }
      signal.throwIfAborted();
      const blocked = this.port.check(caller, action.action);
      if (blocked) return failure(blocked, delivery);
      const image = await grant.target.capture({
        signal, expected: grant.geometry,
        ...(action.action === "screenshot" && action.activity ? { activity: action.activity } : {}),
        ...(action.action === "screenshot" && action.caption ? { caption: action.caption } : {}),
        waitForForegroundMs: grant.mode === "foreground" && grant.state.status === "waiting" ? COMPUTER_USE_LIMITS.handoffMs : 0,
      });
      signal.throwIfAborted();
      const afterCapture = this.port.check(caller, action.action);
      if (afterCapture) return failure(afterCapture, delivery);
      if (image.identity !== grant.target.identity) throw new ComputerUseProviderError("target_lost");
      validateCapture(image);
      if (grant.geometry && !sameGeometry(image.geometry, grant.geometry)) throw new ComputerUseProviderError("geometry_changed");
      const { width, height, mediaType, bytes, visual, occluded, overlayHidden } = image;
      if (overlayHidden && (occluded || !this.options.sessionFeedback || grant.mode !== "background"))
        throw new ComputerUseProviderError("capture_failed");
      grant.overlayHidden = overlayHidden === true;
      grant.occluded = occluded === true;
      if (occluded || overlayHidden) grant.lastIndependent = undefined;
      const feedback = delivery === "sent" && visual !== undefined ? { visual } : {};
      const frameId = randomUUID();
      grant.geometry = Object.freeze({ ...image.geometry });
      grant.frame = { frameId, width, height, wholeWindow: true, geometry: grant.geometry };
      grant.state = { status: "active", title: grant.target.title.slice(0, 512), mode: grant.mode };
      return { ok: true, delivery, ...(guided ? { guided: true as const } : {}),
        frame: { frameId, capturedAt: new Date().toISOString(), width, height, mediaType, bytes, ...feedback, ...(overlayHidden ? { overlayHidden } : {}), ...(occluded ? { occluded } : {}) } };
    } catch (error) {
      grant.lastIndependent = undefined;
      const known = ComputerUseProviderError.from(error);
      const code = signal.aborted ? signal.reason : known?.code ?? (delivery === "unknown" ? "disconnected" : "capture_failed");
      if (delivery === "unknown" && known?.delivery) delivery = known.delivery;
      if (!signal.aborted) {
        if (grant.mode === "background" && (code === "geometry_changed" || code === "stale_frame") &&
            delivery !== "unknown" && !("requestDirect" in action && action.requestDirect)) {
          grant.frame = undefined;
          grant.geometry = undefined;
          return { ...failure(code, delivery), refresh: true };
        }
        if (revokeReason(code)) await this.#revoke(grant, code);
        else if (isComputerUsePauseReason(code)) this.#pause(grant, code);
      }
      return failure(code === "occluded" && grant.mode === "background" ? "feedback_unavailable" : code, delivery);
    } finally {
      caller.signal.removeEventListener("abort", cancel);
      grant.operation = undefined;
    }
  }
}
