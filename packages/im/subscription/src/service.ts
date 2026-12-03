import { notImplementedService, type SourceDefinition, type SubscriptionService } from "@actspace/shared";

/**
 * 骨架：订阅服务能装载，方法先抛「还没实现」。G 在这个文件里换成真实现。
 * 来源（飞书、定时、GitHub、邮件、Webhook）由各来源包经 `registerSource` 登记，这里不依赖它们。
 */
export function createSubscriptionSkeleton(): SubscriptionService {
  return notImplementedService<SubscriptionService>("subscription", {
    list: "async",
    create: "async",
    update: "async",
    delete: "async",
    test: "async",
    sources: "sync",
    registerSource: "sync",
    listAccounts: "async",
    saveAccount: "async",
    deleteAccount: "async",
    listProposals: "async",
    propose: "async",
    decideProposal: "async",
    replyExternal: "async",
    setSpaceArchived: "async",
    forgetSpace: "async",
    observe: "sync",
  }, { sources: (): readonly SourceDefinition[] => [], observe: () => () => undefined });
}
