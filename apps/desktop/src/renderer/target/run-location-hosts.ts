import type { RemoteHandView } from "@actspace/shared";
import type { HostConnection } from "@actspace/shared/host-protocol";
import type { HostDescription } from "./host-directory";

/**
 * 「运行位置」菜单只列完整 Agent：手没有模型，会话只能在本机，手不在这里（agent-core-seed-and-hand.md 第 12 节）。
 * 角色以 `host.describe` 为准；还没 describe（刚连上）时看手视图的角色；两处都没有（旧服务器、读不到）按完整 Agent 处理。
 * 返回原数组时保持引用不变，避免无谓的重渲染。
 */
export function runLocationHosts(
  hosts: readonly HostConnection[],
  descriptions: Readonly<Record<string, HostDescription>>,
  views: readonly RemoteHandView[],
): readonly HostConnection[] {
  const isHand = (host: HostConnection) => {
    const described = descriptions[host.hostId]?.role;
    if (described) return described === "hand";
    return views.find((view) => view.connectionId === host.id)?.role === "hand";
  };
  return hosts.some(isHand) ? hosts.filter((host) => !isHand(host)) : hosts;
}
