import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  ComputerUseProviderError,
  isComputerUsePauseReason,
  type ComputerUseDelivery,
  type ComputerUseErrorCode,
  type ComputerUseProviderEvent,
} from "@actspace/computer-use";

export type Reply = Record<string, unknown>;
type Operation = "permissions" | "resolve" | "open" | "bind" | "select" | "capture" | "send" | "feedback" | "present" | "prepareDirect" | "direct";

const events: readonly ComputerUseProviderEvent[] = [
  "target_lost",
  "geometry_changed",
  "focus_lost",
  "occluded",
  "background_unavailable",
  "target_in_use",
  "paused",
  "emergency_stop",
  "timeout",
  "disconnected",
  "screen_denied",
  "input_denied",
];
const failures: readonly ComputerUseErrorCode[] = [
  ...events,
  "cancelled",
  "unsupported",
  "application_changed",
  "application_not_found",
  "window_unavailable",
  "busy",
  "invalid_geometry",
  "out_of_bounds",
  "stale_frame",
  "input_focus_required",
  "invalid_action",
  "capture_failed",
  "image_limit",
  "input_failed",
];
const maxReplyBytes = 8 * 1024 * 1024;

type Pending = {
  id: number;
  op: Operation;
  signal: AbortSignal;
  resolve: (reply: Reply) => void;
  reject: (error: ComputerUseProviderError) => void;
  cleanUp: () => void;
};

/** A helper owns one grant. There is at most one request and no input queue, including during shutdown. */
export class Connection {
  #next = 0;
  #pending?: Pending;
  #closing = false;
  #closed: Promise<void>;
  #parts: Buffer[] = [];
  #bytes = 0;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onEvent: (event: ComputerUseProviderEvent) => void,
    private readonly onResume?: () => void,
  ) {
    this.#closed = new Promise((resolve) => {
      child.once("close", () => {
        resolve();
        if (!this.#closing) this.#fail("disconnected");
      });
    });
    child.stderr.on("error", () => undefined).resume();
    child.on("error", () => this.#fail("disconnected"));
    child.stdin.on("error", () => this.#fail("disconnected"));
    child.stdout.on("error", () => this.#fail("disconnected"));
    child.stdout.on("data", (chunk: Buffer) => this.#read(chunk));
  }

  request(op: Operation, args: Reply, signal: AbortSignal, timeout: number): Promise<Reply> {
    if (signal.aborted || this.#closing) return Promise.reject(new ComputerUseProviderError("cancelled", "not_sent"));
    if (this.#pending) return Promise.reject(new ComputerUseProviderError("busy", "not_sent"));
    const id = ++this.#next;
    const payload = `${JSON.stringify({ ...args, id, op })}\n`;
    if (Buffer.byteLength(payload) > 16_384)
      return Promise.reject(new ComputerUseProviderError("invalid_action", "not_sent"));
    return new Promise<Reply>((resolve, reject) => {
      let timer = setTimeout(() => this.#fail("timeout"), timeout);
      const cancel = () => {
        if (this.#closing) return;
        if (!["capture", "send", "feedback", "present", "prepareDirect", "direct"].includes(op) || !isComputerUsePauseReason(signal.reason)) {
          void this.close();
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(() => this.#fail("timeout"), 1500);
        this.child.stdin.write(`${JSON.stringify({ op: "cancel", id })}\n`);
      };
      this.#pending = {
        id,
        op,
        signal,
        resolve,
        reject,
        cleanUp: () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
        },
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.child.stdin.write(payload);
    });
  }

  // One-way, outside the request sequence. Never consumes the pending input's reply.
  hideCursor(hold = false): void {
    if (!this.#closing) this.child.stdin.write(hold ? '{"op":"hold","id":0}\n' : '{"op":"hideCursor","id":0}\n');
  }

  resume(): void {
    if (!this.#closing) this.child.stdin.write('{"op":"resume","id":0}\n');
  }

  // Decode each bounded line once. Chunks can split a UTF-8 title or a large base64 PNG.
  #read(chunk: Buffer): void {
    let offset = 0;
    while (!this.#closing && offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
      this.#bytes += part.length;
      if (this.#bytes > maxReplyBytes) return this.#fail("disconnected");
      this.#parts.push(part);
      if (end < 0) return;
      const line = Buffer.concat(this.#parts, this.#bytes);
      this.#parts = [];
      this.#bytes = 0;
      offset = end + 1;
      try {
        const reply: unknown = JSON.parse(line.toString("utf8"));
        if (!reply || typeof reply !== "object" || Array.isArray(reply)) return this.#fail("disconnected");
        this.#handle(reply as Reply);
      } catch {
        this.#fail("disconnected");
      }
    }
  }

  #handle(reply: Reply): void {
    if (reply.resume === true && Object.keys(reply).length === 1 && this.onResume) {
      this.onResume();
      return;
    }
    if ("event" in reply) {
      const event = events.find((code) => code === reply.event);
      if (!event) return this.#fail("disconnected");
      if (isComputerUsePauseReason(event)) this.onEvent(event);
      else this.#fail(event);
      return;
    }
    const pending = this.#pending;
    if (!pending || pending.id !== reply.id) return this.#fail("disconnected");
    const delivery = reply.delivery;
    if (reply.code !== undefined) {
      const code = failures.find((item) => item === reply.code);
      if (!code || (delivery !== "sent" && delivery !== "not_sent" && delivery !== "unknown")) {
        return this.#fail("disconnected");
      }
      this.#endRequest();
      pending.reject(new ComputerUseProviderError(code, delivery));
      return;
    }
    if (pending.op === "send" && delivery !== "sent") return this.#fail("disconnected");
    this.#endRequest();
    if (pending.signal.aborted) {
      const sent = pending.op === "send" || (pending.op === "direct" && delivery !== "not_sent");
      pending.reject(new ComputerUseProviderError("paused", sent ? "sent" : "not_sent"));
      return;
    }
    pending.resolve(reply);
  }

  #endRequest(): void {
    this.#pending?.cleanUp();
    this.#pending = undefined;
  }

  #fail(event: ComputerUseProviderEvent): void {
    if (this.#closing) return;
    void this.close(event);
    this.onEvent(event);
  }

  close(reason: ComputerUseErrorCode = "cancelled"): Promise<void> {
    if (!this.#closing) {
      this.#closing = true;
      const pending = this.#pending;
      this.#endRequest();
      const delivery: ComputerUseDelivery = pending?.op === "send" || pending?.op === "direct" ? "unknown" : "not_sent";
      pending?.reject(new ComputerUseProviderError(reason, delivery));
      this.#parts = [];
      this.child.stdin.end();
      const kill = setTimeout(() => this.child.kill("SIGKILL"), 1500);
      void this.#closed.then(() => clearTimeout(kill));
    }
    return this.#closed;
  }
}
