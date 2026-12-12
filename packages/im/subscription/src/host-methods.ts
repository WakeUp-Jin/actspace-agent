import { install, spaceCall as call, type Registry } from "@actspace/host-methods";

import type { createSubscriptionService } from "./service.js";

export function registerSubscriptionMethods(registry: Registry, service: ReturnType<typeof createSubscriptionService>) {
  const space = { spaceId: "s" } as const;
  const subscription = { ...space, subscriptionId: "s" } as const;
  return install(registry, (on) => {
    on("subscriptions.list", space, (p) => call(async () => [...(await service.list(p.spaceId))]));
    on("subscriptions.create", { ...space, input: "o" }, (p) => call(() => service.create(p.spaceId, p.input)));
    on("subscriptions.update", { ...subscription, patch: "o" }, (p) =>
      call(() => service.update(p.spaceId, p.subscriptionId, p.patch)),
    );
    on("subscriptions.delete", subscription, (p) => call(() => service.delete(p.spaceId, p.subscriptionId)));
    on("subscriptions.test", { source: "s", input: "o" }, (p) => call(() => service.test(p.source, p.input)));
    on("subscriptions.sources", {}, () => call(() => [...service.sources()]));
    on("subscriptions.listChannels", {}, () => call(async () => [...(await service.listChannels())]));
    on(
      "subscriptions.saveChannel",
      {
        ...space,
        "id?": "s",
        kind: "s",
        "name?": "text",
        config: "o",
        "secret?": "text",
        "routes?": "o",
        "filter?": "o",
        "replyAllowed?": "b",
      },
      ({ expectedRevision, ...p }) => call(() => service.saveChannel(p)),
    );
    on("subscriptions.deleteChannel", { channelId: "s" }, (p) => call(() => service.deleteChannel(p.channelId)));
    on("subscriptions.routeTargets", { kind: "s", account: "o" }, (p) =>
      call(async () => [...(await service.routeTargets(p))]),
    );
    on("subscriptions.listProposals", space, (p) => call(async () => [...(await service.listProposals(p.spaceId))]));
    on("subscriptions.decideProposal", { ...space, proposalId: "s", decision: "o" }, (p) =>
      call(() => service.decideProposal(p.spaceId, p.proposalId, p.decision)),
    );
    on("subscriptions.retryReply", { ...space, eventId: "s" }, (p) => call(() => service.retryReply(p)));
  }, operation => service.serializeWrite(operation));
}
