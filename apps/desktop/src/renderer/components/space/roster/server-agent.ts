import { useMemo } from "react";
import { hostIdOfServerAgent, type AgentRecord, type SpaceMemberView } from "@actspace/shared";
import { useHandViews } from "../../../target/hand-directory";
import { defaultModelName, useHostDirectory, type HostDirectorySnapshot } from "../../../target/host-directory";

// 连上的服务器在名册里的 Agent（`origin: "server"`，id 由 `serverAgentId(hostId, agentId)` 生成）：id 固定，界面按 id 就能认出是哪台服务器、哪个实例。
// 角色、模型、连接状态来自设置里的服务器（`host-directory`、`hand-directory`），名册记录本身只有名字和 `server.hostId`；
// 成员在 Space 里的连接状态以服务按绑定报的 `member.remote.connection` 为准，没报过才按服务器列表。

export function isServerAgent(record: Pick<AgentRecord, "id"> & { readonly origin?: AgentRecord["origin"] } | null | undefined): boolean {
  return record != null && (record.origin === "server" || hostIdOfServerAgent(record.id) !== null);
}

export const serverHostIdOf = (agentId: string | null | undefined): string | null => (agentId ? hostIdOfServerAgent(agentId) : null);

export type ServerAgentState = "connected" | "offline" | "removed";
export type ServerAgentRole = "agent" | "hand";

export type ServerAgentView = {
  readonly hostId: string;
  /** 设置里这台服务器的名字；设置里没有（已移除、还没读到）时是 null。 */
  readonly hostName: string | null;
  /** 配了模型是 Agent，没配是手；还没读到时是 null。 */
  readonly role: ServerAgentRole | null;
  /** 服务器默认绑定的模型名；手和还没读到时是 null。 */
  readonly model: string | null;
  /** 手的工具数；还没读到清单时是 null。 */
  readonly toolCount: number | null;
  /** 设置里没有这台服务器是 `removed`，没连上是 `offline`。服务器列表还没读回来时按 `connected`，不闪一下「已移除」。 */
  readonly state: ServerAgentState;
};

const selectHosts = (snapshot: HostDirectorySnapshot) => snapshot.hosts;
const selectDescriptions = (snapshot: HostDirectorySnapshot) => snapshot.descriptions;
const selectLoaded = (snapshot: HostDirectorySnapshot) => snapshot.loaded;

/** 只在服务器 Agent 的组件里调用：它会订阅服务器列表和手视图。 */
export function useServerAgentView(record: { readonly id: string } | null | undefined): ServerAgentView {
  const hostId = serverHostIdOf(record?.id) ?? "";
  const hosts = useHostDirectory(selectHosts);
  const descriptions = useHostDirectory(selectDescriptions);
  const loaded = useHostDirectory(selectLoaded);
  const views = useHandViews();
  return useMemo(() => {
    const host = hosts.find((item) => item.hostId === hostId);
    const description = descriptions[hostId];
    const view = views.find((item) => item.hostId === hostId);
    const role: ServerAgentRole | null = description?.role ?? view?.role ?? null;
    // 当前模型就是服务的默认绑定；没读到时是 null（显示「…」），不拿手视图列表的第一项顶替。
    const model = role === "hand" ? null : defaultModelName(description);
    const state: ServerAgentState = !host ? (loaded ? "removed" : "connected") : host.state === "connected" ? "connected" : "offline";
    return { hostId, hostName: host?.name ?? null, role, model, toolCount: view ? view.tools.length : null, state };
  }, [hosts, descriptions, loaded, views, hostId]);
}

const STATE_OF_CONNECTION = { online: "connected", offline: "offline", removed: "removed" } as const satisfies Record<NonNullable<SpaceMemberView["remote"]>["connection"], ServerAgentState>;

/** Space 里的服务器成员：服务器信息同 `useServerAgentView`，连接状态改用服务按绑定报的（它还会标出「服务器已删除这个实例」）。 */
export function useServerMemberView(member: Pick<SpaceMemberView, "agentId" | "remote">): ServerAgentView {
  const view = useServerAgentView({ id: member.agentId });
  const connection = member.remote?.connection;
  return useMemo(() => (connection ? { ...view, state: STATE_OF_CONNECTION[connection] } : view), [view, connection]);
}

/** 卡片、选择器里服务器 Agent 的模型标签：Agent 写服务器上的模型名，手写「手」。 */
export function serverModelText(view: Pick<ServerAgentView, "role" | "model">): string {
  return view.role === "hand" ? "手" : view.model ?? "…";
}

export function toolCountText(count: number | null): string {
  return count === null ? "手" : `${count} 个工具`;
}

/** 服务器 Agent 在哪台服务器上：写设置里的服务器名（「在 EV2 上」），名字还没读到时写「在服务器上」。 */
export function serverPlaceText(view: Pick<ServerAgentView, "hostName">): string {
  const name = view.hostName?.trim();
  return name ? `在 ${name} 上` : "在服务器上";
}

/** 成员面板里服务器成员的说明那句：开着「在 <服务器名> 上」，关成手「手 · N 个工具」；连不上、服务器已移除换成警告。 */
export function serverMemberLine(view: ServerAgentView, mode: "agent" | "hand"): { readonly text: string; readonly warn: boolean } {
  if (view.state === "removed") return { text: "服务器已移除", warn: true };
  if (view.state === "offline") return { text: "连不上", warn: true };
  if (mode === "hand") return { text: view.toolCount === null ? "手" : `手 · ${view.toolCount} 个工具`, warn: false };
  return { text: serverPlaceText(view), warn: false };
}

/** 成员现在是 Agent 还是手：成员自己的开关为准，没有时按服务器的角色。 */
export function serverModeOf(member: { readonly serverMode?: "agent" | "hand" }, view: Pick<ServerAgentView, "role">): "agent" | "hand" {
  return member.serverMode ?? (view.role === "hand" ? "hand" : "agent");
}
