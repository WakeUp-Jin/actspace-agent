import type { HostConnectionState, HostEvent, HostMethod } from "@actspace/shared/host-protocol";
import type { SessionEventEnvelopeV1, TaskSnapshot } from "@actspace/shared/runtime-v2";
import type { RemoteServerPort } from "../types.js";

export type Call = { readonly method: string; readonly params: Record<string, unknown> };

/** 假服务器：记下调用，按脚本推事件。事件编号从 1 开始，`page` 一页最多 `pageSize` 条。 */
export class FakeServer implements RemoteServerPort {
  state: HostConnectionState = "connected";
  readonly calls: Call[] = [];
  readonly events: SessionEventEnvelopeV1[] = [];
  readonly tasks: TaskSnapshot = { sessionId: "", revision: 0, paused: false, tasks: [], queue: [], runs: [] };
  pageSize = 100;
  /** 掉线时（`state !== connected`）call 会 reject。 */
  readonly #listeners = new Set<(hostId: string, event: HostEvent) => void>();
  readonly #status = new Set<(hostId: string) => void>();
  #cursor = 0;
  #subscription = 0;
  #seq = 0;
  #task = 0;
  subscriptionId = "";
  handler: ((call: Call) => unknown | undefined) | undefined;

  constructor(readonly hostId = "host-1") {}

  status(hostId: string) { return hostId === this.hostId ? this.state : undefined; }
  subscribe(listener: (hostId: string, event: HostEvent) => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  onStatusChange(listener: (hostId: string) => void) { this.#status.add(listener); return () => { this.#status.delete(listener); }; }
  setState(state: HostConnectionState) { this.state = state; for (const listener of this.#status) listener(this.hostId); }

  async call(_hostId: string, method: HostMethod, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (this.state !== "connected") throw new Error("Host is offline");
    const call = { method, params: { ...params } };
    this.calls.push(call);
    const custom = this.handler?.(call);
    if (custom !== undefined) return custom;
    switch (method) {
      case "host.describe": return { workspaces: [{ id: "ws-1", name: "default", path: "/srv" }] };
      case "sessions.create": return { sessionId: params.sessionId };
      case "sessions.update": return {};
      case "sessions.unobserve": return null;
      case "sessions.observe": return { subscriptionId: this.subscriptionId = `sub-${++this.#subscription}`, cursor: 0, snapshot: { observation: { snapshot: { throughJournalSeq: this.#seq } }, tasks: structuredClone(this.tasks), approvals: [] } };
      case "sessions.page": {
        const before = typeof params.beforeSeq === "number" ? params.beforeSeq : Number.MAX_SAFE_INTEGER;
        const eligible = this.events.filter((event) => event.seq < before);
        const events = eligible.slice(-this.pageSize);
        const fromSeq = events[0]?.seq ?? this.#seq + 1;
        return { window: { events, fromSeq, throughJournalSeq: this.#seq, beforeSeq: eligible.length > events.length ? fromSeq : null } };
      }
      case "tasks.submit": {
        const taskId = `t${++this.#task}`;
        this.tasks.tasks.push({ taskId, submissionId: String(params.submissionId), content: String(params.content), acceptedSeq: 0, state: "claimed", targetRunId: null, runId: null, continuationOf: null });
        this.tasks.revision += 1;
        return { task: this.tasks.tasks.at(-1), revision: this.tasks.revision, durableSeq: 1 };
      }
      case "tasks.command": return { snapshot: structuredClone(this.tasks) };
      case "approvals.decide": return null;
      default: return null;
    }
  }

  /** 服务器日志里追加一条事件，并推给订阅者（`offline` 时只进日志，不推）。 */
  push(type: string, data: Record<string, unknown>, options: { readonly surface?: SessionEventEnvelopeV1["surface"]; readonly silent?: boolean } = {}): SessionEventEnvelopeV1 {
    const event = { recordKind: "event", seq: ++this.#seq, type, eventVersion: 1, criticality: "normal", time: new Date().toISOString(), source: { kind: "runtime" }, data, surface: options.surface ?? null, provenance: {} } as unknown as SessionEventEnvelopeV1;
    this.events.push(event);
    if (!options.silent && this.state === "connected") this.#publish({ kind: "projection", update: { sessionId: "spm", throughJournalSeq: event.seq, event } });
    return event;
  }
  #publish(value: unknown) {
    const event = { subscriptionId: this.subscriptionId, epoch: "e", cursor: ++this.#cursor, value } as unknown as HostEvent;
    for (const listener of this.#listeners) listener(this.hostId, event);
  }
  /** 把某个任务置为终态并推 tasks 事件，同时给它记一条 Run。 */
  finish(taskId: string, state: "completed" | "failed" | "cancelled", result: Record<string, unknown> = {}) {
    const task = this.tasks.tasks.find((item) => item.taskId === taskId)!;
    (task as { state: string }).state = state;
    const record = { runId: `run-${taskId}`, taskId, harness: { harnessId: "h", generationId: "g", revision: 1 }, configuration: {}, state, result } as never;
    const index = this.tasks.runs.findIndex((run) => run.taskId === taskId);
    if (index >= 0) (this.tasks.runs as unknown[])[index] = record; else this.tasks.runs.push(record);
    this.tasks.revision += 1;
    if (this.state === "connected") this.#publish({ kind: "tasks", snapshot: structuredClone(this.tasks) });
  }
  running(taskId: string) {
    const task = this.tasks.tasks.find((item) => item.taskId === taskId)!;
    this.tasks.runs.push({ runId: `run-${taskId}`, taskId, harness: { harnessId: "h", generationId: "g", revision: 1 }, configuration: {}, state: "running", result: null } as never);
    (task as { runId: string | null }).runId = `run-${taskId}`;
    this.tasks.revision += 1;
    this.#publish({ kind: "tasks", snapshot: structuredClone(this.tasks) });
  }
  publish(value: unknown) { this.#publish(value); }

  // 一步的常用事件
  step(n: number, extra: { readonly call?: { id: string; name: string }; readonly text?: string; readonly silent?: boolean } = {}) {
    const s = `st-${n}`, r = `rq-${n}`, m = `ms-${n}`;
    const silent = extra.silent ?? false;
    this.push("step/start", { turnId: "rt", stepId: s, agentRunId: "rr", stepIndex: n }, { silent });
    this.push("request/header", { requestId: r, turnId: "rt", stepId: s, routeId: "default", model: "srv-model", contextWindow: 1000, attempt: 1, agentMode: "agent", agentModeRevision: 0 }, { silent });
    this.push("request/context", { requestId: r, turnId: "rt", stepId: s, snapshot: { big: "x".repeat(50) } }, { silent });
    const blocks: unknown[] = [];
    if (extra.text) blocks.push({ type: "text", text: extra.text });
    if (extra.call) blocks.push({ type: "tool-call", callId: extra.call.id, name: extra.call.name, arguments: "{}" });
    this.push("assistant/message", { messageId: m, requestId: r, turnId: "rt", stepId: s, content: blocks, finishReason: extra.call ? "tool-use" : "completed", usage: {} }, { surface: { kind: "append" }, silent });
    if (extra.call) {
      this.push("tool/call", { requestId: r, turnId: "rt", stepId: s, agentRunId: "rr", callId: extra.call.id, pluginId: "tool-shell", name: extra.call.name, args: { command: "ls" } }, { silent });
      this.push("tool/result", { callId: extra.call.id, pluginId: "tool-shell", name: extra.call.name, status: "completed", summary: "ls", modelOutput: [{ type: "text", text: "a b" }], detail: [], artifacts: [], failure: null, renderer: null }, { surface: { kind: "append" }, silent });
    }
    this.push("step/end", { turnId: "rt", stepId: s, reason: extra.call ? "tool-use" : "completed" }, { silent });
  }
}
