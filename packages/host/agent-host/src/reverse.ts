import { randomUUID } from "node:crypto";
import { HOST_LIMITS, HostError, isRecord, peerRequestTimeout, type HostErrorKind, type PeerRequest } from "@actspace/shared/host-protocol";

type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
const kinds: Record<HostErrorKind, true> = {
  UNAUTHENTICATED: true, REVOKED: true, INCOMPATIBLE_PROTOCOL: true, CONFLICT: true,
  MAINTENANCE: true, NOT_FOUND: true, LIMIT_EXCEEDED: true, RECOVERY_BLOCKED: true,
  MISSING_CAPABILITY: true, FORBIDDEN: true,
};
function validKind(value: unknown): value is HostErrorKind {
  return typeof value === "string" && Object.hasOwn(kinds, value);
}

/** Only the socket that received this request can settle its promise. */
export class ReverseRequests {
  readonly #pending = new Map<string, Pending>();
  constructor(private readonly send: (value: unknown) => void) {}
  async request(params: PeerRequest) {
    if (this.#pending.size >= HOST_LIMITS.concurrentRequests)
      throw new HostError("LIMIT_EXCEEDED", "Too many reverse requests", true);
    const id = randomUUID();
    const frame = { jsonrpc: "2.0", id, method: "peer.request", params };
    if (Buffer.byteLength(JSON.stringify(frame)) > HOST_LIMITS.frameBytes)
      throw new HostError("LIMIT_EXCEEDED", "Reverse request too large");
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new HostError("MAINTENANCE", "Reverse acknowledgement unknown", true));
      }, peerRequestTimeout(params));
      timer.unref();
      this.#pending.set(id, { resolve, reject, timer });
      try { this.send(frame); }
      catch (error) { clearTimeout(timer); this.#pending.delete(id); reject(error); }
    });
  }
  accept(value: unknown) {
    if (!isRecord(value) || value.jsonrpc !== "2.0" || typeof value.id !== "string" || "method" in value) return false;
    const pending = this.#pending.get(value.id);
    if (!pending) return true;
    this.#pending.delete(value.id);
    clearTimeout(pending.timer);
    if ("result" in value && !("error" in value)) pending.resolve(value.result);
    else {
      const error = value.error;
      if (isRecord(error) && isRecord(error.data) && validKind(error.data.kind) && typeof error.message === "string")
        pending.reject(new HostError(error.data.kind, error.message, error.data.retryable === true));
      else pending.reject(new Error("Reverse service operation failed"));
    }
    return true;
  }
  close() {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new HostError("MAINTENANCE", "Peer disconnected", true));
    }
    this.#pending.clear();
  }
}
