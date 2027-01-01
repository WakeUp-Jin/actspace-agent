import { randomUUID } from "node:crypto";
import { FixedRendererStreamAdapter } from "../runtime-v2/fixed-renderer-stream-adapter";
import { HandPresentation, displayCall } from "./hand-presentation";
import { recoveryInput, resourceInput } from "./approvals";
import type { AgentLiveEvent, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { RUNTIME_FIXED_RENDERER_CHANNELS, mergePieces, type LiveOutputPiece, type RuntimeLiveEvent } from "@actspace/shared/runtime-v2";
import type { HostEvent, HostObservation, SessionObserveSnapshot, SessionRef, HostApprovalsEvent } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "../service";
import { sessionRef, remoteSessionKey } from "./session-router";

type Position = HostObservation<SessionObserveSnapshot>;
type Watch = {
  ref: SessionRef; stream: FixedRendererStreamAdapter; hand: HandPresentation; position?: Position; buffer?: HostEvent[];
  bytes: number; timer?: NodeJS.Timeout; cursor: number; retries: number;
  skippedRun?: string;
  pausedRun?: string;
  output?: SessionObserveSnapshot["output"];
};
type Callbacks = {
  snapshotGeneration?(host: string): symbol;
  snapshot?(host: string, sessionId: string, observation: SessionObserveSnapshot["observation"], generation?: symbol): void | boolean | Promise<boolean | undefined>;
  send(channel: string, payload: unknown): void;
  approvals(hostId: string, event: HostApprovalsEvent): void;
  invalidate(ref: SessionRef): void;
  child(event: AgentLiveEvent): void;
};

export class Observations {
  private instance: string = randomUUID();
  // The socket can already serve liveOutput while host.observe is still pending.
  private connection = 0;
  private sequence = 0;
  private selected = new Set<string>();
  private streaming?: Set<string>;
  private active: string | null = null;
  private connected = false;
  get isOnline() { return this.connected; }
  private watches = new Map<string, Watch>();
  private byId = new Map<string, Watch>();
  constructor(private readonly rpc: DesktopRpc, private readonly callbacks: Callbacks) {}
  prepared(id: string, request: ApprovalRequest) {
    const watch = this.watches.get(id);
    const args = watch?.stream.preparedArgs(id, request.agentRunId, request.callId);
    return args === undefined ? undefined : { args, workspaceRoot: watch?.position?.snapshot.observation.snapshot.workspaceRoot ?? undefined };
  }
  online(epoch: string) {
    this.instance = epoch + ":" + randomUUID();
    this.sequence = 0;
    this.connected = true;
    this.reconcile(this.connection > 0);
    this.changed("", { kind: "resync-required", reason: "runtime-changed" });
  }
  offline() {
    this.connection++;
    this.connected = false;
    this.rpc.disconnected();
    for (const [id, watch] of this.watches) this.drop(id, watch);
  }
  select(ids: readonly string[], streaming?: readonly string[]) {
    ids.forEach(sessionRef);
    this.selected = new Set(ids);
    this.streaming = streaming && new Set(streaming);
    this.reconcile();
  }
  activate(id: string | null) {
    this.active = id;
    this.reconcile();
  }
  private visible(id: string) {
    return this.streaming === undefined || this.streaming.has(id);
  }
  private reconcile(reconnecting = false) {
    const desired = new Set(this.selected);
    if (this.active) desired.add(this.active);
    for (const [id, watch] of this.watches) {
      if (!desired.has(id)) this.drop(id, watch);
      else if (watch.skippedRun && this.visible(id)) {
        // 只在错过正文后换代，复用快照与增量之间的游标屏障。旧订阅的迟到帧不会混入新底稿。
        this.drop(id, watch);
        if (this.connected) this.start(id, 0, true);
      } else if (!this.visible(id)) watch.stream.flush();
    }
    if (this.connected) for (const id of desired) if (!this.watches.has(id)) this.start(id, 0, reconnecting);
  }
  private drop(id: string, watch: Watch) {
    clearTimeout(watch.timer);
    this.watches.delete(id);
    watch.stream.dispose();
    this.callbacks.invalidate(watch.ref);
    if (watch.position) {
      this.byId.delete(watch.position.subscriptionId);
      if (this.connected) void this.rpc.release(watch.ref.hostId, watch.position).catch(() => {});
    }
  }
  private retry(id: string, watch: Watch) {
    if (this.watches.get(id) !== watch) return;
    this.drop(id, watch);
    this.changed(id, { kind: "resync-required", reason: "overflow" });
    if (!this.connected) return;
    // Keep a cancellable slot, including while a paired target is offline.
    const next = { ...watch, position: undefined, buffer: undefined, retries: watch.retries + 1 };
    this.watches.set(id, next);
    next.timer = setTimeout(() => this.start(id, next.retries), Math.min(5000, next.retries * 250));
  }
  private start(id: string, retries = 0, reconnecting = false) {
    const ref = sessionRef(id);
    const watch: Watch = { ref, hand: new HandPresentation(), stream: new FixedRendererStreamAdapter(() => watch.position?.snapshot.observation.snapshot.workspaceRoot ?? undefined, 33),
      buffer: [], bytes: 0, cursor: -1, retries };
    watch.stream.subscribe(value => {
      // 切走前的最后 33 ms 可能还在合并器里。
      if ((value.type === "assistant_text_delta" || value.type === "assistant_thinking_delta") && value.sessionId === id && !this.visible(id)) {
        watch.skippedRun = value.agentRunId;
        return;
      }
      this.callbacks.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentStream, watch.hand.output(value));
    });
    this.watches.set(id, watch);
    watch.timer = setTimeout(() => this.retry(id, watch), 60_000);
    void this.subscribe(id, watch, reconnecting || retries > 0).catch(() => this.retry(id, watch));
  }
  private async subscribe(id: string, watch: Watch, resuming: boolean) {
    const { ref } = watch;
    const connection = this.connection;
    const generation = ref.hostId ? this.callbacks.snapshotGeneration?.(ref.hostId) : undefined;
    const position = await this.rpc.request("sessions.observe", { sessionId: ref.sessionId }, ref.hostId);
    if (this.watches.get(id) !== watch) {
      if (connection === this.connection) await this.rpc.release(ref.hostId, position);
      return;
    }
    watch.position = position;
    watch.cursor = position.cursor;
    this.byId.set(position.subscriptionId, watch);
    if (ref.hostId && this.callbacks.snapshot) {
      if (await this.callbacks.snapshot(ref.hostId, ref.sessionId, position.snapshot.observation, generation) === false)
        throw new Error("会话历史已变更，请重新读取");
      if (this.watches.get(id) !== watch) return;
    }
    const { tasks, approvals, output } = position.snapshot;
    watch.output = output;
    // Reattach display inputs before releasing any start/result buffered during
    // resubscription. Only local pending calls need a tool detail read.
    const [baseline, inputs] = await Promise.all([
      this.observedBaseline(id, watch, output),
      Promise.all(approvals.map(request => recoveryInput(this.rpc, ref.hostId, request))),
    ]);
    if (this.watches.get(id) !== watch) return;
    if (output && !baseline && this.visible(id)) {
      // 等待审批资料时标签已重新打开，此时尚未放行任何增量。
      this.drop(id, watch);
      this.start(id, 0, true);
      return;
    }
    approvals.forEach((request, index) => {
      watch.hand.rememberApproval(request);
      watch.stream.rememberApproval(id, request.agentRunId, request.callId, inputs[index]!.args, !!request.origin);
    });
    clearTimeout(watch.timer);
    watch.retries = 0;
    this.changed(id, { kind: "resync-required", reason: "runtime-changed" });
    // A disconnected renderer can miss the end of a run or a queue pause. Space
    // tabs can also miss these while another tab is observed, even when idle.
    if (resuming || position.snapshot.observation.snapshot.space)
      this.changed(id, { message: "task-queue-updated" });
    const run = tasks.runs.find(item => item.state === "running");
    if (run) {
      if (output && !this.visible(id)) watch.skippedRun = run.runId;
      this.callbacks.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentStream, { type: "agent_run_started", sessionId: id, agentRunId: run.runId, recoveredReset: true });
      this.callbacks.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentStream, { type: "live_output_baseline", sessionId: id, agentRunId: run.runId,
        revision: output?.revision ?? 0, segments: this.visible(id) ? baseline?.segments ?? [] : [] });
    }
    this.callbacks.approvals(ref.hostId, { kind: "approvals", sessionId: ref.sessionId, requests: approvals });
    const queued = watch.buffer;
    watch.buffer = undefined;
    for (const event of queued ?? []) this.accept(event);
  }
  async liveOutput(id: string) {
    const ref = sessionRef(id);
    const watch = this.watches.get(id);
    if (!this.visible(id)) {
      // 队列恢复也可能主动读底稿，后台只确认游标，切回后统一从当前订阅的快照恢复。
      if (watch?.output) watch.skippedRun = watch.output.runId;
      return { runId: watch?.output?.runId ?? null, revision: watch?.output?.revision ?? 0, segments: [] };
    }
    if (watch && watch.position && !watch.buffer && watch.output !== undefined) {
      const result = await this.readBaseline(ref, watch.output);
      if (this.watches.get(id) !== watch) throw new Error("会话订阅已变更");
      return result;
    }
    const connection = this.connection;
    const generation = ref.hostId ? this.callbacks.snapshotGeneration?.(ref.hostId) : undefined;
    const temporary = await this.rpc.request("sessions.observe", { sessionId: ref.sessionId }, ref.hostId);
    if (connection !== this.connection) throw new Error("服务已断开");
    try {
      if (ref.hostId && this.callbacks.snapshot &&
          await this.callbacks.snapshot(ref.hostId, ref.sessionId, temporary.snapshot.observation, generation) === false)
        throw new Error("会话历史已变更，请重新读取");
      if (connection !== this.connection) throw new Error("服务已断开");
      const result = await this.readBaseline(ref, temporary.snapshot.output);
      if (connection !== this.connection) throw new Error("服务已断开");
      return result;
    } finally {
      if (connection === this.connection) await this.rpc.release(ref.hostId, temporary).catch(() => {});
    }
  }
  private async pauseOutput(watch: Watch, runId: string) {
    const { ref, position } = watch;
    if (!position?.snapshot.canPauseOutput || watch.pausedRun === runId) return;
    watch.pausedRun = runId;
    await this.rpc.request("sessions.pauseOutput", {
      sessionId: ref.sessionId, subscriptionId: position.subscriptionId, generation: position.generation, runId,
    }, ref.hostId);
  }
  private async observedBaseline(id: string, watch: Watch, output: SessionObserveSnapshot["output"]) {
    if (!output) return null;
    const { ref } = watch;
    if (this.visible(id)) {
      const baseline = await this.readBaseline(ref, output, () => this.visible(id) && this.watches.get(id) === watch);
      if (baseline || this.watches.get(id) !== watch) return baseline;
      // 已经开始分页才切走，仍需放行本次观察的状态事件。
    }
    watch.skippedRun = output.runId;
    if (watch.position?.snapshot.canPauseOutput) {
      try {
        await this.pauseOutput(watch, output.runId);
        return null;
      } catch {
        // 配对的目标服务认识暂停请求，中间的转发服务仍可能是旧版。
        if (this.watches.get(id) !== watch) return null;
      }
    }
    if (output.revision > 0) {
      // 旧服务与转发层都在等底稿读完。直接从末尾确认游标，不能让审批等到订阅超时。
      await this.rpc.request("sessions.output", {
        sessionId: ref.sessionId, runId: output.runId, afterRevision: output.revision,
      }, ref.hostId);
    }
    return null;
  }
  private async readBaseline(ref: SessionRef, output: SessionObserveSnapshot["output"], needed?: () => boolean) {
    if (!output) return null;
    const pieces: LiveOutputPiece[] = [];
    for (let after = 0; after < output.revision;) {
      if (needed && !needed()) return null;
      const page = await this.rpc.request("sessions.output", { sessionId: ref.sessionId, runId: output.runId, afterRevision: after }, ref.hostId);
      if (page.runId !== output.runId) throw new Error("输出轮次已变更");
      // Revisions are global. Another session may own the tail of this range.
      if (!page.chunks.length) break;
      if (page.next <= after) throw new Error("输出页游标未前进");
      pieces.push(...page.chunks.filter(piece => piece.revision <= output.revision));
      after = page.next;
    }
    return { ...output, segments: mergePieces(pieces) };
  }
  changed(sessionId: string, detail: Partial<RuntimeLiveEvent> = {}) {
    this.callbacks.send(RUNTIME_FIXED_RENDERER_CHANNELS.sessionLiveEvent, { emittedAt: new Date().toISOString(), event: {
      schemaVersion: 1, runtimeInstanceId: this.instance, liveSeq: ++this.sequence, throughJournalSeq: -1,
      sessionId, kind: "runtime-live", message: "session-title-updated", ...detail,
    } });
  }
  // O(1) lookup per delta. Only the bounded pre-baseline buffer counts incoming bytes.
  accept(event: HostEvent) {
    const watch = this.byId.get(event.subscriptionId);
    const p = watch?.position;
    if (!watch || !p || p.generation !== event.generation || p.epoch !== event.epoch ||
        p.sourceHostId !== event.sourceHostId || p.sourceEpoch !== event.sourceEpoch || event.cursor < watch.cursor) return;
    const { ref, stream } = watch, id = remoteSessionKey(ref);
    const value = event.value;
    if (value.kind === "resync-required") { this.retry(id, watch); return; }
    if (event.cursor === watch.cursor) return;
    if (watch.buffer) {
      watch.bytes += Buffer.byteLength(JSON.stringify(event));
      if (watch.buffer.length >= 4096 || watch.bytes > 8 * 1024 * 1024) this.retry(id, watch);
      else watch.buffer.push(event);
      return;
    }
    watch.cursor = event.cursor;
    if (value.kind === "live") {
      if (value.event.sessionId !== ref.sessionId) {
        if (value.event.kind !== "tool-progress" && value.event.parentSessionId === ref.sessionId) {
          const child = { ...value.event, parentSessionId: id, sessionId: remoteSessionKey({ ...ref, sessionId: value.event.sessionId }) };
          this.callbacks.child(child);
          stream.accept(child);
        }
        return;
      }
      if ("liveRevision" in value.event && value.event.liveRevision !== undefined)
        watch.output = { runId: value.event.agentRunId, revision: value.event.liveRevision };
      if ((value.event.kind === "assistant-delta" || value.event.kind === "reasoning-delta") && !this.visible(id)) {
        watch.skippedRun = value.event.agentRunId;
        // 只在有文字时才请求；空闲切换零开销。暂停失败时本地仍然过滤。
        if (watch.pausedRun !== watch.skippedRun && p.snapshot.canPauseOutput)
          void this.pauseOutput(watch, watch.skippedRun).catch(() => {});
        return;
      }
      if (value.event.kind === "run-state" && ["completed", "aborted", "failed", "step-limit"].includes(value.event.message)) {
        watch.output = null;
        if (watch.skippedRun === value.event.agentRunId) watch.skippedRun = undefined;
      }
      if (value.event.kind === "tool-progress") {
        stream.flush();
        stream.progress({ ...value.event, sessionId: id });
        this.changed(id, { ...value.event, sessionId: id, current: value.event.completed });
      } else stream.accept(watch.hand.input({ ...value.event, sessionId: id }));
      return;
    }
    stream.flush();
    this.callbacks.invalidate(ref);
    if (value.kind === "projection") {
      const update = { ...value.update, sessionId: id, ...(value.update.event ? { event: { ...displayCall(value.update.event), sessionId: id } } : {}) };
      this.changed(id, { kind: "journal-update", throughJournalSeq: update.throughJournalSeq, update });
    } else if (value.kind === "approvals") {
      for (const request of value.requests) {
        if (!request.origin) continue;
        watch.hand.rememberApproval(request);
        stream.rememberApproval(id, request.agentRunId, request.callId, resourceInput(request).args, true);
      }
      this.callbacks.approvals(ref.hostId, value);
    } else this.changed(id, { message: value.kind === "tasks" ? "task-queue-updated" : "session-title-updated" });
  }
}
