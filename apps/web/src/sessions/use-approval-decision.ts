import { useCallback, useEffect, useRef, useState } from "react";
import { isRecord } from "@actspace/shared/host-protocol";
import { useHostsStore, useHostConnection } from "../connection/use-hosts";

export type DecisionKind = "once" | "session" | "deny";
export type DecisionState = { readonly status: "idle" | "pending" | "done"; readonly picked: DecisionKind | null; readonly error: string | null };
const IDLE: DecisionState = { status: "idle", picked: null, error: null };

/**
 * approvals.decide 的三种状态：提交中、已决定、失败（失败回到 idle 并带原因）。
 * 提交中和已决定都不接受再次点击。
 */
export function useApprovalDecision(hostId: string, sessionId: string, requestId: string, onDecided?: (kind: DecisionKind) => void, onStale?: () => Promise<void>) {
  const connection = useHostConnection(hostId);
  const store = useHostsStore();
  const [state, setState] = useState<DecisionState>(IDLE);
  const busy = useRef(false);
  const identity = JSON.stringify([hostId, sessionId, requestId]);
  const current = useRef(identity);
  current.current = identity;
  useEffect(() => { busy.current = false; setState(IDLE); }, [identity]);

  const decide = useCallback(async (kind: DecisionKind, suggestionId?: string) => {
    if (busy.current) return;
    if (!connection) { setState({ status: "idle", picked: null, error: "已断开，正在重连…" }); return; }
    busy.current = true;
    setState({ status: "pending", picked: kind, error: null });
    try {
      await connection.client.call("approvals.decide", { sessionId, requestId, kind, ...(suggestionId ? { suggestionId } : {}) });
      store.approvalDecided(hostId, sessionId, requestId);
      if (current.current !== identity) return;
      setState({ status: "done", picked: kind, error: null });
      onDecided?.(kind);
    } catch (error) {
      store.reportError(hostId, error);
      if (current.current !== identity) return;
      if (isRecord(error) && error.kind === "NOT_FOUND") {
        store.approvalDecided(hostId, sessionId, requestId);
        setState({ status: "done", picked: null, error: "此审批已处理或过期，正在刷新…" });
        try { await onStale?.(); } catch (refreshError) { store.reportError(hostId, refreshError); }
        return;
      }
      busy.current = false;
      setState({ status: "idle", picked: null, error: error instanceof Error ? error.message : "审批提交失败" });
    }
  }, [connection, store, hostId, sessionId, requestId, identity, onDecided, onStale]);
  return { state, decide };
}
