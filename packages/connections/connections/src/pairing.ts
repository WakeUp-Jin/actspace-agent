import { HostError, type HostPairingProgress, type HostPairingStage } from "@actspace/shared/host-protocol";

/** OS encryption cannot be cancelled; stop waiting and never commit its late result. */
export function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) { void work.catch(() => undefined); return Promise.reject(signal.reason); }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
const STAGES: HostPairingStage[] = ["connect", "authenticate", "credentials", "verify"];
const TIMEOUT_REASON: Record<HostPairingStage, string> = {
  connect: "服务器一直没有连上，请检查地址、网络或 SSH 配置。",
  authenticate: "服务器一直没有完成配对，请检查服务器是否正常运行。",
  credentials: "系统钥匙串一直没有回应，请检查是否有未处理的钥匙串授权窗口。",
  verify: "服务器连接验证或本机保存一直没有完成，请检查服务器和本机存储。",
};
export class HostPairing {
  readonly controller = new AbortController();
  readonly signal: AbortSignal = this.controller.signal;
  readonly elapsedMs = [0, 0, 0, 0];
  stage: HostPairingStage = "connect";
  codeUsed = false;
  #started = Date.now();
  readonly #timer: ReturnType<typeof setTimeout>;
  constructor(readonly requestId: string, private readonly emit: (progress: HostPairingProgress) => void) {
    this.#timer = setTimeout(() => this.controller.abort(new Error(`连接已超过 60 秒，${TIMEOUT_REASON[this.stage]}`)), 60_000);
    this.publish("running");
  }
  check() { this.signal.throwIfAborted(); }
  wait<T>(work: Promise<T>) { return abortable(work, this.signal); }
  advance(stage: HostPairingStage) {
    this.check(); this.#record(); this.stage = stage; this.#started = Date.now(); this.publish("running");
  }
  #record() { this.elapsedMs[STAGES.indexOf(this.stage)] += Date.now() - this.#started; this.#started = Date.now(); }
  publish(state: HostPairingProgress["state"], error?: string) {
    this.#record();
    this.emit({ requestId: this.requestId, stage: this.stage, state, elapsedMs: [...this.elapsedMs], ...(error ? { error } : {}) });
  }
  finish(error?: unknown) {
    clearTimeout(this.#timer);
    const failure = this.signal.aborted ? this.signal.reason : error;
    if (!failure) { this.publish("completed"); return; }
    const message = failure instanceof Error ? failure.message : String(failure);
    const detail = this.codeUsed ? `${message}这个连接码已经用掉了，请在服务器上重新生成。` : this.stage === "authenticate" ? `${message}这个连接码可能已经用掉了，请在服务器上重新生成。` : message;
    this.publish(this.signal.aborted && !/60 秒/.test(message) ? "cancelled" : "failed", detail);
    return failure instanceof HostError ? new HostError(failure.kind, detail, failure.retryable) : new Error(detail);
  }
  #committing = false;
  commit() { this.check(); this.#committing = true; clearTimeout(this.#timer); }
  cancel() { if (!this.#committing) this.controller.abort(new Error("已取消连接。")); }
}
