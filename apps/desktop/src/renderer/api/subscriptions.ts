import type {
  SourceAccount,
  SourceAccountInput,
  SourceAccountSaved,
  SourceDefinition,
  ReplyExternalResult,
  SourceTestInput,
  SourceTestResult,
  SubscriptionInput,
  SubscriptionPatch,
  SubscriptionProposal,
  SubscriptionProposalDecision,
  SubscriptionSaved,
  SubscriptionView,
} from "@actspace/shared";
import { getBridge } from "./bridge";
import { unwrapSpaceCall } from "./space-call";

/**
 * 订阅和来源账号。每个函数失败时抛 `SpaceCallError`。
 *
 * 密钥只进不出：提交时 `secret` 是明文（空串 = 清除，不给 = 保持）；读回只有 `hasSecret`。
 * 系统生成的密钥（webhook 签名密钥）只在 `createSubscription` / `updateSubscription` / `saveSourceAccount` / `decideProposal` 同意那次返回的
 * `generatedSecret` 里带一次，界面显示一次（带复制）就丢，不要放进状态库、本地存储、日志。
 */

export async function listSubscriptions(spaceId: string): Promise<SubscriptionView[]> {
  return unwrapSpaceCall(getBridge().subscriptions.list(spaceId));
}

export async function createSubscription(spaceId: string, input: SubscriptionInput): Promise<SubscriptionSaved> {
  return unwrapSpaceCall(getBridge().subscriptions.create({ spaceId, input }));
}

export async function updateSubscription(spaceId: string, subscriptionId: string, patch: SubscriptionPatch): Promise<SubscriptionSaved> {
  return unwrapSpaceCall(getBridge().subscriptions.update({ spaceId, subscriptionId, patch }));
}

export async function deleteSubscription(spaceId: string, subscriptionId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().subscriptions.delete({ spaceId, subscriptionId }));
}

/** 保存前检查凭据和连通性。 */
export async function testSubscriptionSource(source: string, input: SourceTestInput): Promise<SourceTestResult> {
  return unwrapSpaceCall(getBridge().subscriptions.test({ source, input }));
}

/** 已装的来源和各自的字段表（界面按它生成表单，不写死来源）。 */
export async function listSubscriptionSources(): Promise<SourceDefinition[]> {
  return unwrapSpaceCall(getBridge().subscriptions.sources());
}

export async function listSourceAccounts(): Promise<SourceAccount[]> {
  return unwrapSpaceCall(getBridge().subscriptions.listAccounts());
}

export async function saveSourceAccount(input: SourceAccountInput): Promise<SourceAccountSaved> {
  return unwrapSpaceCall(getBridge().subscriptions.saveAccount(input));
}

export async function deleteSourceAccount(accountId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().subscriptions.deleteAccount(accountId));
}

export async function listSubscriptionProposals(spaceId: string): Promise<SubscriptionProposal[]> {
  return unwrapSpaceCall(getBridge().subscriptions.listProposals(spaceId));
}

/** 拒绝直接结束；同意时带上用户补全后的订阅内容，保存时建订阅并记为同意（返回新订阅，含这次生成的密钥）。 */
export async function decideSubscriptionProposal(spaceId: string, proposalId: string, decision: SubscriptionProposalDecision): Promise<SubscriptionSaved | null> {
  return unwrapSpaceCall(getBridge().subscriptions.decideProposal({ spaceId, proposalId, decision }));
}

/**
 * 重发失败的对外回复。只有失败的才行：已发出或正在发送的会抛 `SpaceCallError`（`CONFLICT`，`message` 是原因）。
 * 结果也会经订阅推送（`reply` 变化）更新那一行的状态。
 */
export async function retrySubscriptionReply(spaceId: string, eventId: string): Promise<ReplyExternalResult> {
  return unwrapSpaceCall(getBridge().subscriptions.retryReply({ spaceId, eventId }));
}
