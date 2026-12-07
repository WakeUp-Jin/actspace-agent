import { HostError, parseHostBusyMessage, type HostConnection, type HostSetModelInput, type HostSetModelResult } from "@actspace/shared/host-protocol";
import type { HostModelFailure, HostModelProgress, HostModelSource, HostModelStage, HostSetModelRequest } from "@actspace/shared";

const STAGES: readonly HostModelStage[] = ["write", "restart", "reconnect"];
/** 回复发出后，服务器停机、重启、重新连上和重读 `host.describe` 一共等这么久。 */
export const MODEL_CHANGE_TIMEOUT_MS = 60_000;
/** 重启期间多久尝试一次重新连接（连接表自己的退避最长 30 秒）。 */
export const MODEL_CHANGE_POLL_MS = 1_000;

/** 改模型要用到的连接表、手 / Agent 目录和模型来源；测试里换成假的。 */
export type ModelChangeDeps = {
  registry: {
    list(): HostConnection[];
    subscribe(listener: () => void): () => void;
    call(hostId: string, method: "host.setModel", params: Readonly<Record<string, unknown>>): Promise<unknown>;
    reconnect(id: string): Promise<void>;
  };
  hands: { describedCount(hostId: string): number; subscribe(listener: () => void): () => void };
  models: { resolve(source: HostModelSource | null): HostSetModelInput | null };
  emit(progress: HostModelProgress): void;
  timeoutMs?: number;
  pollMs?: number;
};

/** `host.setModel` 失败 → 界面要写的失败。没有原因细节的错误一律用固定的话，不把服务器或网络的原文带出去。 */
export function classifyModelChangeError(error: unknown): HostModelFailure {
  const message = error instanceof Error ? error.message : "";
  if (error instanceof HostError) {
    if (error.kind === "CONFLICT" && parseHostBusyMessage(message) !== null) return { code: "busy" };
    if (error.kind === "CONFLICT") return { code: "error", message: "服务器正在处理另一次模型修改，请稍后再试。" };
    if (error.kind === "MAINTENANCE" || error.kind === "RECOVERY_BLOCKED") return { code: "error", message: "服务器还没准备好，请稍后再试。" };
  }
  const invalid = /^Invalid model configuration: (.+)$/s.exec(message);
  if (invalid) return { code: "rejected", message: invalid[1]!.trim() };
  if (/connection lost|timed out/i.test(message)) return { code: "error", message: "没有收到服务器的回复，请检查连接后重试。" };
  return { code: "error", message: "写入失败，请重试。" };
}

/** 一台服务器一次只做一件：写入配置 → 重启服务 → 重新连接。进度经 `emit` 推给 renderer，最后一次进度也是返回值。 */
export class HostModelChanges {
  readonly #active = new Set<string>();
  constructor(private readonly deps: ModelChangeDeps) {}

  async run(request: HostSetModelRequest): Promise<HostModelProgress> {
    const { hostId, requestId } = request;
    const elapsed = [0, 0, 0];
    let stage: HostModelStage = "write", since = Date.now();
    const publish = (state: HostModelProgress["state"], failure?: HostModelFailure): HostModelProgress => {
      const now = Date.now();
      elapsed[STAGES.indexOf(stage)]! += now - since; since = now;
      const progress: HostModelProgress = { requestId, stage, state, elapsedMs: [...elapsed], ...(failure ? { failure } : {}) };
      this.deps.emit(progress);
      return progress;
    };
    const advance = (next: HostModelStage) => {
      const now = Date.now();
      elapsed[STAGES.indexOf(stage)]! += now - since; stage = next; since = now;
      publish("running");
    };
    const fail = (failure: HostModelFailure) => publish("failed", failure);

    if (this.#active.has(hostId)) return fail({ code: "error", message: "服务器正在处理另一次模型修改，请稍后再试。" });
    this.#active.add(hostId);
    try {
      publish("running");
      let input: HostSetModelInput | null;
      try { input = this.deps.models.resolve(request.source); }
      catch (error) { return fail({ code: "error", message: error instanceof Error ? error.message : "写入失败，请重试。" }); }
      const connection = () => this.deps.registry.list().find((item) => item.hostId === hostId);
      const target = connection();
      if (!target || target.state !== "connected") return fail({ code: "error", message: "服务器没有连接，请先重新连接。" });
      const describedBefore = this.deps.hands.describedCount(hostId);

      let result: HostSetModelResult;
      try { result = await this.deps.registry.call(hostId, "host.setModel", { model: input }) as HostSetModelResult; }
      catch (error) { return fail(classifyModelChangeError(error)); }
      if (result?.restart === "manual") { advance("restart"); return publish("manual"); }

      advance("restart");
      const deadline = Date.now() + (this.deps.timeoutMs ?? MODEL_CHANGE_TIMEOUT_MS);
      // 服务器回复后自己停机：先等连接断开，再等它重新连上、`host.describe` 重读完。
      const reread = () => this.deps.hands.describedCount(hostId) > describedBefore;
      const stopped = await this.#until(deadline, () => connection()?.state !== "connected" || reread(), () => undefined);
      advance("reconnect");
      const back = stopped && await this.#until(deadline, () => connection()?.state === "connected" && reread(), () => {
        const now = connection();
        if (now?.state === "offline") void this.deps.registry.reconnect(now.id).catch(() => undefined);
      });
      if (!back) return fail({ code: "not-reconnected" });
      return publish("completed");
    } finally { this.#active.delete(hostId); }
  }

  /** 等条件成立：连接表或目录变化时检查，也按固定间隔检查（`tick` 在每次间隔时先跑）；到时间返回 false。 */
  #until(deadline: number, ready: () => boolean, tick: () => void): Promise<boolean> {
    return new Promise((resolve) => {
      const stops: (() => void)[] = [];
      let timer: ReturnType<typeof setInterval> | undefined;
      const finish = (value: boolean) => { if (timer) clearInterval(timer); for (const stop of stops) stop(); resolve(value); };
      const check = () => { if (ready()) finish(true); else if (Date.now() >= deadline) finish(false); };
      stops.push(this.deps.registry.subscribe(check), this.deps.hands.subscribe(check));
      timer = setInterval(() => { tick(); check(); }, this.deps.pollMs ?? MODEL_CHANGE_POLL_MS);
      check();
    });
  }
}
