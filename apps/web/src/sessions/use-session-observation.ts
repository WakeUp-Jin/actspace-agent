import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useHostsStore, useHostConnection } from "../connection/use-hosts";
import { EMPTY_OBSERVATION, SessionObserver, type ObservationState } from "./session-observer";

export type SessionObservation = ObservationState & {
  /** 当前没有可用连接：界面继续显示旧内容，输入禁用。 */
  readonly disconnected: boolean;
  readonly loadOlder: () => Promise<void>;
  /** tasks.command 回包里的新快照交给观察器。 */
  readonly applyTasks: SessionObserver["applyTasks"];
  readonly refresh: () => Promise<void>;
};

const never = () => () => undefined;

/**
 * 进入会话 observe，离开 unobserve；连接对象换了（重连）就重新 observe。
 * epoch 不变时沿用投影，epoch 变了整体替换；重连期间继续显示上一次的内容。
 */
export function useSessionObservation(hostId: string, sessionId: string, enabled = true): SessionObservation {
  const connection = useHostConnection(hostId);
  const store = useHostsStore();
  const [observer, setObserver] = useState<SessionObserver | null>(null);
  const previous = useRef<SessionObserver | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (!connection) { previous.current?.dispose(); return; }
    const before = previous.current;
    const next = new SessionObserver(connection, sessionId, {
      onError: error => store.reportError(hostId, error),
      ...(before && before.connection.hostId === hostId && before.sessionId === sessionId ? { carry: before.getState(), ...(before.epoch === connection.epoch ? { store: before.store } : {}) } : {}),
    });
    before?.dispose();
    previous.current = next;
    setObserver(next);
    void next.start();
    return () => next.dispose();
  }, [connection, hostId, sessionId, store, enabled]);

  const current = observer?.connection.hostId === hostId && observer.sessionId === sessionId ? observer : null;
  const state = useSyncExternalStore(current ? current.subscribe : never, current ? current.getState : () => EMPTY_OBSERVATION);
  const loadOlder = useCallback(() => (current ? current.loadOlder() : Promise.resolve()), [current]);
  const refresh = useCallback(() => (current ? current.refresh() : Promise.resolve()), [current]);
  const applyTasks = useCallback<SessionObserver["applyTasks"]>(snapshot => current?.applyTasks(snapshot), [current]);
  return { ...state, disconnected: connection === null, loadOlder, applyTasks, refresh };
}
