import { useEffect, useRef, useState } from "react";
import type { HostConnection, HostPairingProgress } from "@actspace/shared/host-protocol";
import { hostsApi } from "../../../api/hosts";
import { eventsApi } from "../../../api/events";
import { connectionError } from "./host-copy";

function pairingError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const detail = message.replace(/^.*?(?=连接已超过 60 秒|已取消连接。)/, "");
  if (/^(连接已超过 60 秒|已取消连接。)/.test(detail)) return detail;
  const used = message.match(/这个连接码.*$/)?.[0] ?? "";
  return `${connectionError(error)}${used}`;
}

export function useHostPairing() {
  const [progress, setProgress] = useState<HostPairingProgress | null>(null);
  const [receivedAt, setReceivedAt] = useState(0);
  const [now, setNow] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const active = useRef<string | null>(null);
  const latest = useRef<HostPairingProgress | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = eventsApi.hostPairingProgress(value => {
      if (value.requestId !== active.current) return;
      latest.current = value;
      const time = Date.now(); setProgress(value.error ? { ...value, error: pairingError(value.error) } : value); setReceivedAt(time); setNow(time);
      if (value.state === "failed" || value.state === "cancelled") active.current = null;
    });
    return () => {
      mounted.current = false; unsubscribe();
      const requestId = active.current; active.current = null;
      if (requestId) void hostsApi.cancelPairing({ requestId }).catch(() => undefined);
    };
  }, []);
  const busy = progress?.state === "running";
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const start = async (operation: (requestId: string) => Promise<HostConnection>, success: (result: HostConnection) => void | Promise<void>) => {
    if (active.current) return;
    const requestId = crypto.randomUUID(); active.current = requestId;
    const time = Date.now(); setReceivedAt(time); setNow(time); setCancelling(false);
    latest.current = { requestId, stage: "connect", state: "running", elapsedMs: [0, 0, 0, 0] };
    setProgress(latest.current);
    try {
      const result = await operation(requestId);
      if (!mounted.current || active.current !== requestId) return;
      active.current = null;
      setProgress(previous => previous?.requestId === requestId ? { ...previous, state: "completed" } : previous);
      await success(result);
    } catch (error) {
      if (!mounted.current || active.current !== requestId) return;
      active.current = null;
      setProgress(previous => previous?.requestId === requestId ? { ...previous, state: "failed", error: pairingError(error) } : previous);
    }
  };
  const cancel = async () => {
    const requestId = active.current;
    if (!requestId) return;
    setCancelling(true);
    try {
      await hostsApi.cancelPairing({ requestId });
      if (!mounted.current) return;
      if (active.current === requestId && latest.current?.state !== "completed") {
        active.current = null;
        setProgress(previous => previous?.requestId === requestId ? { ...previous, state: "cancelled", error: "已取消连接。" } : previous);
      }
    } catch (error) {
      if (mounted.current && active.current === requestId) setProgress(previous => previous ? { ...previous, error: pairingError(error) } : previous);
    } finally { if (mounted.current) setCancelling(false); }
  };
  return { progress, busy, cancelling, start, cancel, clear: () => { if (!active.current) setProgress(null); }, tickMs: busy ? Math.max(0, now - receivedAt) : 0 };
}
