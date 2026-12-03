import type { HostView } from "../../connection/hosts-store";
import { formatListTime } from "../sessions/list-model";

export type HostState = { readonly text: string; readonly tone: "approval" | "ok" | "plain" | "bad"; readonly dim: boolean };

/**
 * 服务器行右侧只显示一项，优先级：N 个等你 > 已连接 · N 个运行中 > 已连接 > 重连中 > 连不上 · 时间 > 没配模型 > 已被移除。
 * 「没配模型」顶替「已连接」（只当手的服务器连上也不能跑会话）；已被移除优先，因为凭证已清、其余都不成立。
 */
export function hostState(host: HostView, waiting: number, now: Date = new Date()): HostState {
  if (host.status === "revoked" || host.status === "unauthenticated") return { text: "已被移除", tone: "bad", dim: true };
  if (waiting > 0) return { text: `${waiting} 个等你`, tone: "approval", dim: false };
  if (host.status === "ready") {
    if (host.role === "hand") return { text: "没配模型", tone: "plain", dim: false };
    return { text: host.running.size > 0 ? `已连接 · ${host.running.size} 个运行中` : "已连接", tone: "ok", dim: false };
  }
  if (host.status === "failed") return { text: host.lastConnectedAt ? `连不上 · ${formatListTime(host.lastConnectedAt, now)}` : "连不上", tone: "bad", dim: true };
  return { text: host.status === "connecting" ? "连接中" : "重连中", tone: "plain", dim: false };
}

/** 状态点颜色：已连接翡翠，连不上和已被移除红，其余灰。 */
export function hostDotTone(host: HostView): "ok" | "bad" | undefined {
  if (host.status === "ready") return "ok";
  if (host.status === "failed" || host.status === "revoked" || host.status === "unauthenticated") return "bad";
  return undefined;
}

/** 其他服务器（不含 exceptHostId）里有待审批请求的台数。 */
export function otherHostsWaiting(pending: readonly { readonly hostId: string }[], exceptHostId: string | null): number {
  return new Set(pending.filter(entry => entry.hostId !== exceptHostId).map(entry => entry.hostId)).size;
}

export function waitingCount(pending: readonly { readonly hostId: string }[], hostId: string): number {
  return pending.filter(entry => entry.hostId === hostId).length;
}
