import { useCallback, useEffect, useRef, useState } from "react";
import { isRecord } from "@actspace/shared/host-protocol";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { useHostsStore, useHostConnection } from "../connection/use-hosts";

export type SessionListState = {
  readonly sessions: readonly RuntimeSessionListItem[] | null;
  readonly error: unknown;
  readonly refresh: () => Promise<void>;
};
export const SESSION_LIST_DEBOUNCE_MS = 300;

/** 只读取指定服务器的列表；审批和运行状态由 HostsStore 独立持续订阅。 */
export function useSessionList(hostId: string): SessionListState {
  const store = useHostsStore();
  const connection = useHostConnection(hostId);
  const [state, setState] = useState<{ hostId: string; sessions: readonly RuntimeSessionListItem[] | null; error: unknown }>({ hostId, sessions: null, error: null });
  const current = useRef({ hostId, connection });
  current.current = { hostId, connection };
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    if (!connection || current.current.hostId !== hostId) return;
    try {
      const sessions = await connection.client.call("sessions.list") as RuntimeSessionListItem[];
      if (request !== revision.current || current.current.connection !== connection || current.current.hostId !== hostId) return;
      setState({ hostId, sessions: sessions.filter(item => !item.metadata.archived), error: null });
    } catch (error) {
      if (request !== revision.current || current.current.connection !== connection || current.current.hostId !== hostId) return;
      store.reportError(hostId, error);
      setState(previous => ({ hostId, sessions: previous.hostId === hostId ? previous.sessions : null, error }));
    }
  }, [connection, hostId, store]);
  useEffect(() => {
    if (!connection) return;
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = connection.events.on(connection.hostSubscriptionId, value => {
      if (!isRecord(value) || value.kind !== "sessions-changed") return;
      // 固定 300ms 窗口合并事件，持续流式输出时也会刷新，不反复延后计时。
      timer ??= setTimeout(() => { timer = undefined; void refresh(); }, SESSION_LIST_DEBOUNCE_MS);
    });
    return () => { stop(); clearTimeout(timer); revision.current++; };
  }, [connection, refresh]);
  return { sessions: state.hostId === hostId ? state.sessions : null, error: state.hostId === hostId ? state.error : null, refresh };
}
