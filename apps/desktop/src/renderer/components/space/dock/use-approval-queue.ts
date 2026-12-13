import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalDecideInput, PendingApprovalInfo } from "@actspace/shared";
import type { MemberBinding } from "@actspace/shared/host-protocol";
import { approvalsApi } from "../../../api/approvals";
import { sessionsApi } from "../../../api/sessions";
import { useOptionalSessionProjection } from "../../../session";
import { submitApprovalDecision } from "../../messages/ApprovalParts";
import { permissionModeLabel } from "../../workbench/PermissionModeControl";
import { memberSessionKey, recordPermissionReceipt, sessionGrantOf } from "../model/remote-member";
import { COORD_TAB, type TabKey } from "../model/space-selectors";
import { useSpaceModel } from "../model/space-store-registry";
import { notifySpace } from "../toast/space-toast";

/**
 * 输入区审批托盘的数据：这个 Space 里状态是「等你决定」的成员和协调 Agent，各自会话里还没处理的审批。
 * 只在会话进入或离开「等你决定」时重读，不轮询；返回全部，「不含正在看的那个」由调用方用 `awaitingElsewhere` 去掉。
 */

export type ApprovalItem = {
  /** 审批请求 id。 */
  readonly key: string;
  readonly tabKey: TabKey;
  readonly agentName: string;
  /** 头像序号：成员是 Agent 的头像；协调 Agent 用 Space 的头像序号。 */
  readonly avatar: number;
  readonly local: boolean;
  readonly sessionId: string;
  /** 远程成员的绑定：审批归对方的服务保管，按这个绑定答，答完用收据里的权限。本机成员和协调 Agent 没有。 */
  readonly remote?: MemberBinding;
  readonly approval: PendingApprovalInfo;
};

/**
 * `approve-full-access`：本机成员先允许这一条，成功后只把这条审批所属的会话切到「完全权限」；
 * 远程成员由对方的服务同时处理这次决定和权限变更，回来的收据说明实际生效的模式。
 * `approve-session`（本会话都允许）只给远程成员，且只在请求带着可复用的建议时可选。
 */
export type ApprovalDecision = "reject" | "approve" | "approve-session" | "approve-full-access";

export const DECIDE_FAILED_MESSAGE = "没有处理成功，请稍后再试。";
export const FULL_ACCESS_FAILED_MESSAGE = "已允许这一次，切换完全权限没有成功";

/** 这一条已经被允许（并已从队列移走），只是后面切换权限没成功；托盘把它写成红字，不再对原条目重试。 */
export class ApprovalPartialError extends Error {
  constructor() {
    super(FULL_ACCESS_FAILED_MESSAGE);
    this.name = "ApprovalPartialError";
  }
}

type Waiting = { tabKey: TabKey; agentName: string; avatar: number; local: boolean; sessionId: string; remote?: MemberBinding; approvalIds?: readonly string[] };

export function awaitingElsewhere(items: readonly ApprovalItem[], currentTab: TabKey): ApprovalItem[] {
  return items.filter((item) => item.tabKey !== currentTab);
}

/** `_currentTab` 只为调用处读起来自然；不在这里过滤（见 `awaitingElsewhere`）。 */
export function useApprovalQueue(spaceId: string, _currentTab: TabKey): {
  items: ApprovalItem[];
  decide: (item: ApprovalItem, decision: ApprovalDecision) => Promise<void>;
  loading: boolean;
} {
  const detail = useSpaceModel(spaceId).detail;
  const bridge = useOptionalSessionProjection()?.bridge;
  const waiting = useMemo<Waiting[]>(() => {
    if (!detail) return [];
    const list: Waiting[] = [];
    if (detail.coordinator.status === "awaiting-decision") {
      list.push({ tabKey: COORD_TAB, agentName: "协调 Agent", avatar: detail.space.avatar, local: false, sessionId: detail.space.coordinator.sessionId });
    }
    for (const member of detail.members) {
      if (member.status !== "awaiting-decision") continue;
      // 远程成员按地址读对方那条会话等着的审批；还没有会话就没有可读的。
      const sessionId = memberSessionKey(member);
      if (sessionId === null) continue;
      list.push({ tabKey: member.agentId, agentName: member.name, avatar: member.avatar, local: member.local, sessionId, ...(member.location === "server" && member.binding ? { remote: member.binding } : {}), ...(member.remote ? { approvalIds: member.remote.approvalIds } : {}) });
    }
    return list;
  }, [detail]);
  // 状态签名：只有「哪些会话在等」变了才重读（detail 每次推送都是新对象）。
  const signature = waiting.map((item) => `${item.tabKey}\u0000${item.sessionId}\u0000${item.agentName}\u0000${item.avatar}\u0000${item.local}\u0000${item.remote?.memberId ?? ""}\u0000${item.approvalIds?.join(",") ?? ""}`).join("\u0001");
  const [state, setState] = useState<{ items: ApprovalItem[]; loading: boolean }>({ items: [], loading: false });
  // 已经答掉的请求号（请求号不复用）：只按请求号移除，同一会话后来的新请求不受影响。
  const decided = useRef(new Set<string>());

  // waiting 由 signature 决定内容；detail 的引用变化不重读。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在 signature 变化时重读
  useEffect(() => {
    if (waiting.length === 0) {
      setState((prev) => (prev.items.length === 0 && !prev.loading ? prev : { items: [], loading: false }));
      return;
    }
    let active = true;
    setState((prev) => (prev.loading ? prev : { ...prev, loading: true }));
    void Promise.all(
      waiting.map((who) =>
        approvalsApi
          .listPending({ sessionId: who.sessionId })
          .then((pending) => (pending ?? []).map((approval): ApprovalItem => ({ key: approval.requestId, tabKey: who.tabKey, agentName: who.agentName, avatar: who.avatar, local: who.local, sessionId: who.sessionId, ...(who.remote ? { remote: who.remote } : {}), approval })))
          .catch(() => [] as ApprovalItem[]),
      ),
    ).then((groups) => {
      if (!active) return;
      // 读的过程中已经答掉的请求不能被这次（可能更早发出的）结果重新放回来。
      const items = groups.flat().filter((entry) => !decided.current.has(entry.key)).sort((a, b) => a.approval.createdAt - b.approval.createdAt);
      setState({ items, loading: false });
    });
    return () => { active = false; };
  }, [signature]);

  const decide = useCallback(async (item: ApprovalItem, decision: ApprovalDecision) => {
    if (item.remote) {
      await decideRemote(item, item.remote, decision);
      decided.current.add(item.key);
      setState((prev) => ({ ...prev, items: prev.items.filter((entry) => entry.key !== item.key) }));
      return;
    }
    const accepted = await submitApprovalDecision({
      requestId: item.approval.requestId,
      ...(item.approval.hostId ? { hostId: item.approval.hostId } : {}),
      decision: decision === "reject" ? "deny" : "once",
    });
    if (!accepted) throw new Error(DECIDE_FAILED_MESSAGE);
    decided.current.add(item.key);
    setState((prev) => ({ ...prev, items: prev.items.filter((entry) => entry.key !== item.key) }));
    if (decision !== "approve-full-access") return;
    // 只改这条审批所属的会话，不改 Space 的统一权限，也不动别的成员。
    const switched = await sessionsApi.setPermissionMode({ sessionId: item.sessionId, mode: "full-access" }).then((result) => result.ok, () => false);
    if (!switched) throw new ApprovalPartialError();
    // 让该会话的权限投影马上更新（没在观察的会话是空操作，打开它的标签时会重读）。
    await bridge?.refreshRelated(item.sessionId).catch(() => undefined);
  }, [bridge]);

  return { items: state.items, decide, loading: state.loading };
}

function remoteDecisionInput(item: ApprovalItem, binding: MemberBinding, decision: ApprovalDecision): ApprovalDecideInput | null {
  const base = { requestId: item.approval.requestId, hostId: item.approval.hostId ?? binding.hostId };
  switch (decision) {
    case "reject": return { ...base, decision: "deny" };
    case "approve": return { ...base, decision: "once" };
    case "approve-full-access": return { ...base, decision: "full-access" };
    case "approve-session": {
      // 没有可复用的建议就没有这个选项：不把允许一次算成长期许可，也不替用户选一个范围。
      const suggestion = sessionGrantOf(item.approval);
      return suggestion ? { ...base, decision: "session", suggestionId: suggestion.suggestionId } : null;
    }
  }
}

/**
 * 远程成员的审批：请求带着 `hostId` 发给对方的服务，由对方按绑定、调用和审批编号裁决。
 * 回来的收据带实际生效的权限和版本：记下来（过期版本不覆盖新值），和要的不一样就明说。
 */
async function decideRemote(item: ApprovalItem, binding: MemberBinding, decision: ApprovalDecision): Promise<void> {
  const input = remoteDecisionInput(item, binding, decision);
  if (!input) throw new Error(DECIDE_FAILED_MESSAGE);
  const result = await approvalsApi.submit(input).catch((error: unknown) => {
    console.error("Failed to submit approval decision", error);
    return null;
  });
  if (!result?.ok) {
    console.warn("Approval decision was not accepted", result?.reason);
    throw new Error(result?.reason || DECIDE_FAILED_MESSAGE);
  }
  const receipt = result.receipt;
  if (!receipt) return;
  const effective = recordPermissionReceipt(binding, receipt);
  if (decision === "approve-full-access" && effective && effective.mode !== "full-access") {
    notifySpace(`已允许这一次，实际权限：${permissionModeLabel(effective.mode)}`);
  }
}
