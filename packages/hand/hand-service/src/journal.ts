import { coreEvent, type CoreEventDataMap } from "@actspace/shared/runtime-v2";
import type { SessionHandle } from "@actspace/session-persistence";
import type { SessionEventCandidateV1 } from "@actspace/session-journal";
import type { ToolExecutionResult, ToolJournalPort } from "@actspace/tool-runtime";
import { handApprovalFields } from "./evaluation.js";

type CallIds = { readonly turnId: string; readonly stepId: string; readonly agentRunId: string };
type Lane = CallIds & { readonly order: string[]; readonly ready: Map<string, CoreEventDataMap["tool/result"]>; readonly calls: Map<string, { readonly pluginId: string; readonly name: string }> };

/**
 * 一个手会话的记录员。桌面端并发发来的调用（同一个回合、同一步）共用一段 Turn 和 Step，
 * 写的事件和 Agent 循环一样：`tool/call`、`tool-workflow/run-start`、`permission/*`、`tool/result`。
 * 日志要求同一步里工具结果按 `tool/call` 的顺序提交，所以先完成的调用先把结果记在内存里，轮到它再写。
 * 桌面端进入下一步时，上一步还没结束的调用被作废成 `outcome-unknown`（桌面端那边早已把它们当结果未知处理）。
 */
export class HandJournal {
  #tail: Promise<unknown> = Promise.resolve();
  #lane: Lane | undefined;
  #session: SessionHandle | undefined;

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  /** 写 `tool/call`；这一步的第一次调用同时开 Turn 和 Step。 */
  begin(session: SessionHandle, ids: CallIds, call: { readonly callId: string; readonly pluginId: string; readonly name: string; readonly args: unknown }): Promise<void> {
    return this.#enqueue(async () => {
      this.#session = session;
      if (this.#lane !== undefined && (this.#lane.turnId !== ids.turnId || this.#lane.stepId !== ids.stepId)) await this.#close("superseded");
      const events: SessionEventCandidateV1[] = [];
      const opening = this.#lane === undefined;
      if (opening) {
        events.push(coreEvent("turn/start", { turnId: ids.turnId, agentRunId: ids.agentRunId, mode: "agent", modeRevision: 1 }));
        events.push(coreEvent("step/start", { turnId: ids.turnId, stepId: ids.stepId, agentRunId: ids.agentRunId, stepIndex: 0 }));
      }
      events.push(coreEvent("tool/call", { requestId: `hand-${call.callId}`, turnId: ids.turnId, stepId: ids.stepId, agentRunId: ids.agentRunId, callId: call.callId, pluginId: call.pluginId, name: call.name, args: call.args as never }));
      await session.appendMany(events);
      if (opening) this.#lane = { ...ids, order: [], ready: new Map(), calls: new Map() };
      this.#lane!.order.push(call.callId);
      this.#lane!.calls.set(call.callId, { pluginId: call.pluginId, name: call.name });
    });
  }

  /** 给 Tool Runtime 的记录端口。调用不在当前这一步里（已被作废）时，事件悄悄丢掉。 */
  portFor(callId: string): ToolJournalPort {
    const open = (): SessionHandle | undefined => this.#lane?.order.includes(callId) ? this.#session : undefined;
    return {
      recordDispatch: fact => this.#enqueue(async () => { await open()?.append(coreEvent("tool-workflow/run-start", fact)); }),
      checkpointBeforeBody: () => this.#enqueue(async () => { const session = open(); if (session !== undefined) await session.flush(session.lastSeq); }),
      recordPermission: (type, data) => this.#enqueue(async () => {
        const session = open();
        if (!session) return;
        // Execution rebuilds the request with local suggestion IDs. Keep them linked to permission/decided.
        const event = type === "permission/asked" && "reasons" in data
          ? coreEvent("permission/asked", { ...data, ...handApprovalFields(data) })
          : coreEvent(type, data);
        await session.append(event);
      }),
      commitResult: result => this.settle(callId, resultData(result)),
    };
  }

  /** 这次调用的结果到了：记下来，能按顺序写的就写。 */
  settle(callId: string, data: CoreEventDataMap["tool/result"]): Promise<void> {
    return this.#enqueue(async () => {
      const lane = this.#lane;
      if (lane === undefined || !lane.order.includes(callId)) return;
      lane.ready.set(callId, data);
      await this.#flush(lane);
    });
  }

  /** 没有执行中的调用时返回 true。 */
  get idle(): boolean { return this.#lane === undefined; }

  async #flush(lane: Lane): Promise<void> {
    const events: SessionEventCandidateV1[] = [];
    while (lane.order.length > 0 && lane.ready.has(lane.order[0]!)) {
      const callId = lane.order.shift()!;
      events.push(coreEvent("tool/result", lane.ready.get(callId)!, { surface: { kind: "append" } }));
      lane.ready.delete(callId);
    }
    if (lane.order.length === 0) events.push(...closing(lane, "completed"));
    if (events.length > 0) await this.#session!.appendMany(events);
    if (lane.order.length === 0 && this.#lane === lane) this.#lane = undefined;
  }

  async #close(reason: "superseded"): Promise<void> {
    const lane = this.#lane;
    if (lane === undefined) return;
    for (const callId of lane.order) {
      if (lane.ready.has(callId)) continue;
      const call = lane.calls.get(callId)!;
      lane.ready.set(callId, { callId, pluginId: call.pluginId, name: call.name, status: "outcome-unknown", summary: `Not settled before the ${reason} step began.`, modelOutput: [], detail: [], artifacts: [], failure: null, renderer: null });
    }
    await this.#flush(lane);
  }
}

function closing(lane: CallIds, reason: "completed"): SessionEventCandidateV1[] {
  return [
    coreEvent("step/end", { turnId: lane.turnId, stepId: lane.stepId, reason: "tool-use" }),
    coreEvent("turn/end", { turnId: lane.turnId, reason }),
  ];
}

export function resultData(result: ToolExecutionResult): CoreEventDataMap["tool/result"] {
  return {
    ...(result.approvalMode ? { approvalMode: result.approvalMode } : {}),
    ...(result.approvalReason ? { approvalReason: result.approvalReason } : {}),
    callId: result.callId, pluginId: result.pluginId, name: result.name, status: result.status, summary: result.summary,
    modelOutput: result.modelOutput as never, detail: result.detail as never, artifacts: result.artifacts as never,
    failure: (result.failure ?? null) as never, renderer: (result.renderer ?? null) as never,
  };
}
