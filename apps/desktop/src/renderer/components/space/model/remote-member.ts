// 远程成员（别的服务上的 Agent）在界面里的纯函数：怎么按地址找会话、哪一行有「当 Agent」开关、
// 审批收据里的生效权限怎么合并。不碰 store，不依赖 React。
import { useSyncExternalStore } from "react";
import { DEFAULT_AGENT_ID, type PendingApprovalInfo, type SpaceMemberView } from "@actspace/shared";
import type { MemberBinding, MemberStatusSnapshot } from "@actspace/shared/host-protocol";
import type { GrantSuggestion, PermissionMode } from "@actspace/shared/runtime-v2";
import { encodeSessionLocator } from "@actspace/shared/session-locator";

type MemberLike = Pick<SpaceMemberView, "location" | "sessionId" | "address" | "binding" | "permissionMode" | "permissionVersion" | "remote">;

export const isRemoteMember = (member: Pick<SpaceMemberView, "location">): boolean => member.location === "server";

/**
 * 成员的会话「按什么打开」。本机成员是本机会话编号；远程成员按地址：`address.hostId` 说明发往哪个服务、`address.sessionId` 是对方那条会话。
 * 第一次调用之前远程成员没有对话：地址里没有 `sessionId`，或者先发过文件（地址已有会话，但服务报的调用版本 `remote.version` 还是 0），
 * 都返回 null，只显示成员资料，不为打开面板建会话、不读对方。首次调用后版本大于 0，才按地址打开过程。
 */
export function memberSessionKey(member: Pick<SpaceMemberView, "location" | "sessionId" | "address" | "remote">): string | null {
  if (member.location !== "server") return member.sessionId;
  const address = member.address;
  if (!address?.sessionId) return null;
  if (member.remote?.version === 0) return null;
  return encodeSessionLocator({ hostId: address.hostId, sessionId: address.sessionId });
}

/** 只有服务器的默认 Agent 成员有「当 Agent」开关（V2-04 2.7）：按目标实例编号认，不按显示编号认。 */
export const isDefaultServerMember = (member: Pick<SpaceMemberView, "location" | "address">): boolean =>
  member.location === "server" && member.address?.agentId === DEFAULT_AGENT_ID;

export type RemoteConnection = MemberStatusSnapshot["connection"];

/** 服务报的连接状态；还没报过（旧推送、刚加入）是 undefined，由调用方用服务器列表补。 */
export const remoteConnectionOf = (member: Pick<SpaceMemberView, "remote">): RemoteConnection | undefined => member.remote?.connection;

// ---------- 审批收据里的生效权限 ----------

export type EffectivePermission = { readonly mode: PermissionMode; readonly version: number };
type PermissionReceiptLike = { readonly permissionMode: PermissionMode; readonly version: number; readonly stale?: boolean };

/**
 * 合并一份收据：版本比现有的新才覆盖；`stale` 的收据（服务说它已经过期）和同版本的重复收据都不改。
 * 返回现有值的引用表示没有变化。
 */
export function settlePermission(current: EffectivePermission | undefined, receipt: PermissionReceiptLike): EffectivePermission | undefined {
  if (receipt.stale === true) return current;
  if (current && receipt.version <= current.version) return current;
  return { mode: receipt.permissionMode, version: receipt.version };
}

/** 成员现在实际生效的权限：成员记录（Mac 按版本同步）和收据里版本更新的那个。本机成员没有版本，返回 undefined。 */
export function effectivePermissionOf(member: Pick<MemberLike, "location" | "permissionMode" | "permissionVersion">, receipt: EffectivePermission | undefined): EffectivePermission | undefined {
  if (member.location !== "server" || member.permissionMode === undefined) return receipt;
  const recorded: EffectivePermission = { mode: member.permissionMode, version: member.permissionVersion ?? 0 };
  return receipt ? settlePermission(recorded, { permissionMode: receipt.mode, version: receipt.version }) : recorded;
}

const keyOf = (binding: MemberBinding): string => `${binding.pairingId}\u0000${binding.spaceId}\u0000${binding.memberId}`;
const receipts = new Map<string, EffectivePermission>();
const listeners = new Set<() => void>();

/** 托盘拿到收据后记一份；同一个绑定只留版本最新的。返回现在生效的值。 */
export function recordPermissionReceipt(binding: MemberBinding, receipt: PermissionReceiptLike): EffectivePermission | undefined {
  const key = keyOf(binding);
  const current = receipts.get(key);
  const next = settlePermission(current, receipt);
  if (next && next !== current) {
    receipts.set(key, next);
    for (const listener of listeners) listener();
  }
  return next;
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** 远程成员实际生效的权限；本机成员（含协调 Agent 传 null）或还没有任何版本时是 undefined。 */
export function useEffectivePermission(member: Pick<MemberLike, "location" | "binding" | "permissionMode" | "permissionVersion"> | null): EffectivePermission | undefined {
  const binding = member?.binding;
  const receipt = useSyncExternalStore(subscribe, () => (binding ? receipts.get(keyOf(binding)) : undefined));
  return member ? effectivePermissionOf(member, receipt) : undefined;
}

/** 测试用。 */
export function clearPermissionReceipts(): void {
  receipts.clear();
  for (const listener of listeners) listener();
}

// ---------- 审批建议 ----------

/** 托盘「本会话都允许」用的建议：请求带着可复用的建议才有；没有就没有这个选项，不授长期许可。优先精确的那条。 */
export function sessionGrantOf(approval: Pick<PendingApprovalInfo, "grantSuggestions">): GrantSuggestion | undefined {
  const suggestions = approval.grantSuggestions?.filter((item) => item.lifetime === "session") ?? [];
  return suggestions.find((item) => item.selector.kind === "exact") ?? suggestions[0];
}
