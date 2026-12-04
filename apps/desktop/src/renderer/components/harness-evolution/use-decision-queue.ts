import { useCallback, useEffect, useRef, useState } from "react";
import type { EvolutionEffectiveTiming } from "@actspace/shared";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { EVOLUTION_UNDO_MS, friendlyError, type QueuedDecision } from "./evolution-model";

export type DecideInput = {
  readonly id: string;
  readonly title: string;
  readonly decision: "approve" | "reject";
  readonly reason?: string;
  readonly index: number;
  readonly effective?: EvolutionEffectiveTiming;
  /** 批准一个会长出新 Agent 的修改时，用户起的名字。 */
  readonly agentName?: string;
};

/**
 * 待审核的决定先留在页面上 5 秒，期间可以撤销，过了才发给 Host（V2-03 §3.3）。
 * 离开页面（组件卸载）和关闭窗口时，还没发的决定立刻发出去，不丢。发出去以后撤销就没有了：那一行只写结果。
 */
export function useDecisionQueue(delayMs: number = EVOLUTION_UNDO_MS) {
  const [decisions, setDecisions] = useState<ReadonlyMap<string, QueuedDecision>>(() => new Map());
  const table = useRef(new Map<string, QueuedDecision>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const mounted = useRef(true);

  const publish = useCallback(() => { if (mounted.current) setDecisions(new Map(table.current)); }, []);
  const patch = useCallback((id: string, change: Partial<QueuedDecision>) => {
    const entry = table.current.get(id);
    if (!entry) return;
    table.current.set(id, { ...entry, ...change });
    publish();
  }, [publish]);
  const clearTimer = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const send = useCallback((id: string) => {
    const entry = table.current.get(id);
    if (!entry || (entry.phase !== "waiting" && entry.phase !== "failed")) return;
    clearTimer(id);
    table.current.set(id, { ...entry, phase: "sending", error: undefined });
    publish();
    const reason = entry.decision === "reject" ? entry.reason?.trim() || undefined : undefined;
    const agentName = entry.decision === "approve" ? entry.agentName?.trim() || undefined : undefined;
    void harnessEvolutionApi.decide({ id, decision: entry.decision, ...(reason ? { reason } : {}), ...(agentName ? { agentName } : {}) }).then(
      (result) => patch(id, { phase: "sent", result }),
      (error: unknown) => patch(id, { phase: "failed", error: friendlyError(error) }),
    );
  }, [clearTimer, patch, publish]);

  const decide = useCallback((input: DecideInput) => {
    clearTimer(input.id);
    table.current.set(input.id, { ...input, phase: "waiting" });
    publish();
    timers.current.set(input.id, setTimeout(() => send(input.id), delayMs));
    // 批准那一行要写生效时机，列表上没有它：没展开看过详情的话，静默取一次。
    if (input.decision === "approve" && input.effective === undefined) {
      void harnessEvolutionApi.getEdit(input.id).then((detail) => {
        const effective = detail?.review?.effective ?? detail?.effective;
        if (effective) patch(input.id, { effective });
      }, () => undefined);
    }
  }, [clearTimer, delayMs, patch, publish, send]);

  /** 5 秒内撤销：什么都没发出去，那一行回到待审核。发送失败的也可以放弃。 */
  const undo = useCallback((id: string) => {
    const entry = table.current.get(id);
    if (!entry || (entry.phase !== "waiting" && entry.phase !== "failed")) return;
    clearTimer(id);
    table.current.delete(id);
    publish();
  }, [clearTimer, publish]);

  const flushAll = useCallback(() => {
    for (const id of [...table.current.keys()]) if (table.current.get(id)?.phase === "waiting") send(id);
  }, [send]);

  useEffect(() => {
    mounted.current = true;
    const onClose = () => flushAll();
    window.addEventListener("pagehide", onClose);
    window.addEventListener("beforeunload", onClose);
    return () => {
      window.removeEventListener("pagehide", onClose);
      window.removeEventListener("beforeunload", onClose);
      mounted.current = false;
      flushAll();
    };
  }, [flushAll]);

  return { decisions, decide, undo, retry: send };
}
