import { useCallback, useEffect, useRef, useState } from "react";
import type { HostModelFailure, HostModelProgress, HostModelSource } from "@actspace/shared";
import { hostsApi } from "../../../api/hosts";
import { eventsApi } from "../../../api/events";

export type ModelPhase = "edit" | "confirmRemove" | "applying" | "failed" | "manual";

const OPENING: HostModelProgress = { requestId: "", stage: "write", state: "running", elapsedMs: [0, 0, 0] };
const SEND_FAILED: HostModelFailure = { code: "error", message: "写入失败，请重试。" };

/**
 * 一台服务器的模型修改：编辑 → 写入配置 → 重启服务 → 重新连接。进度由 main 经 `hostModelProgress` 推来
 * （最后一次也是 `hosts.setModel` 的返回值），这里只按 requestId 认自己的那次，并给进行中的一步继续计时。
 */
export function useHostModelChange({ hostId, connectionId, connected, onCompleted, autoOpen = false, onAutoOpened }: {
  hostId: string;
  connectionId: string;
  connected: boolean;
  /** 三步走完（或重新连接后确认已连上）时调用：刷新列表。 */
  onCompleted: () => Promise<unknown> | void;
  /** 从「添加服务器」的「配置模型」跳过来：自动展开一次这个编辑区。 */
  autoOpen?: boolean;
  /** `autoOpen` 用掉之后调用，让调用方清掉触发位，避免下次渲染重复展开。 */
  onAutoOpened?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<ModelPhase>("edit");
  const [progress, setProgress] = useState<HostModelProgress>(OPENING);
  const [receivedAt, setReceivedAt] = useState(0);
  const [now, setNow] = useState(0);
  const active = useRef<string | null>(null);
  const lastSource = useRef<HostModelSource | null>(null);
  const offlineSeen = useRef(false);
  const mounted = useRef(true);
  const completed = useRef(onCompleted);
  completed.current = onCompleted;

  const settle = useCallback((next: HostModelProgress) => {
    if (!mounted.current) return;
    const time = Date.now(); setReceivedAt(time); setNow(time); setProgress(next);
    if (next.state === "completed") {
      active.current = null; setOpen(false); setPhase("edit"); setProgress(OPENING);
      void Promise.resolve(completed.current()).catch(() => undefined);
    } else if (next.state === "failed") { active.current = null; setPhase("failed"); }
    else if (next.state === "manual") { active.current = null; setPhase("manual"); }
    else setPhase("applying");
  }, []);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = eventsApi.hostModelProgress((value: HostModelProgress) => { if (value.requestId === active.current) settle(value); });
    return () => { mounted.current = false; unsubscribe(); };
  }, [settle]);

  useEffect(() => {
    if (!autoOpen) return;
    setOpen(true);
    onAutoOpened?.();
  }, [autoOpen, onAutoOpened]);

  const running = phase === "applying";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const apply = useCallback(async (source: HostModelSource | null) => {
    if (active.current) return;
    const requestId = crypto.randomUUID(); active.current = requestId; lastSource.current = source;
    settle({ ...OPENING, requestId });
    try {
      const result = await hostsApi.setModel({ hostId, requestId, source });
      if (active.current === requestId || result.state !== "running") settle(result);
    } catch {
      if (active.current === requestId) settle({ requestId, stage: "write", state: "failed", elapsedMs: [0, 0, 0], failure: SEND_FAILED });
    }
  }, [hostId, settle]);

  /** 「重新连接」：服务器没有重新连上时再连一次，连上就算完成。 */
  const reconnect = useCallback(async () => {
    if (active.current) return;
    const requestId = crypto.randomUUID(); active.current = requestId;
    const elapsedMs = [...progress.elapsedMs];
    settle({ requestId, stage: "reconnect", state: "running", elapsedMs });
    try {
      await hostsApi.reconnect(connectionId);
      if (active.current === requestId) settle({ requestId, stage: "reconnect", state: "completed", elapsedMs });
    } catch {
      if (active.current === requestId) settle({ requestId, stage: "reconnect", state: "failed", elapsedMs, failure: { code: "not-reconnected" } });
    }
  }, [connectionId, progress.elapsedMs, settle]);

  // 超时失败之后服务器自己重新连上了：同样算完成。要先看到离线，再看到在线。
  const waiting = phase === "failed" && progress.failure?.code === "not-reconnected";
  useEffect(() => {
    if (!waiting) { offlineSeen.current = false; return; }
    if (!connected) offlineSeen.current = true;
    else if (offlineSeen.current) settle({ ...progress, state: "completed" });
  }, [waiting, connected, progress, settle]);

  const toEdit = useCallback(() => { setPhase("edit"); setProgress(OPENING); }, []);
  return {
    open, phase, progress, failure: progress.failure,
    tickMs: running ? Math.max(0, now - receivedAt) : 0,
    /** 服务器正在重启或重新连接：行上显示「重启中」。 */
    restarting: running && progress.stage !== "write",
    toggle: () => { if (phase === "applying") return; setOpen(value => !value); if (open) toEdit(); },
    close: () => { setOpen(false); toEdit(); },
    apply, reconnect, toEdit,
    /** 手动重启的提示点「完成」：收起编辑区，刷新列表。 */
    finish: () => { setOpen(false); toEdit(); void Promise.resolve(completed.current()).catch(() => undefined); },
    retry: () => { void apply(lastSource.current); },
    askRemove: () => setPhase("confirmRemove"),
    cancelRemove: () => setPhase("edit"),
  };
}
