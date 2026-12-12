import { hostname } from "node:os";
import { HostError, type HostParams, HostRequestError, stringParam, type HostDescribeResult } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields } from "./plugin.js";

export const hostPlugin = defineHostPlugin("host", ({ add, options, registry }) => {
  const { config, observations, approvals } = options;
  add("host.describe", async (params) => {
    fields(params, []);
    const described: HostDescribeResult = {
      state: options.state(), workspaces: config.workspaces,
      models: config.providers.flatMap(provider => provider.models.map(model => ({ id: `${provider.id}/${model}`, provider: provider.id, name: model }))),
      ...(config.defaultModel === undefined ? {} : { defaultModel: config.defaultModel }),
      role: config.defaultModel === undefined ? "hand" : "agent",
      hostName: options.hostName ?? config.hostName ?? hostname(),
      platform: { os: process.platform, arch: process.arch },
      capabilities: { terminal: false, gitReview: !!registry.capabilities()["review.getSnapshot"], browser: !!registry.capabilities()["browserBridge.getStatus"], ...(options.hand ? { hand: true } : {}), panels: true },
    };
    return described;
  });
  add("host.observe", async (params, context) => {
    fields(params, []); return observations.observe("host", async () => ({ approvals: approvals.list(), state: options.state(), running: options.runningSessions?.() ?? [] }), context);
  });
  add("host.unobserve", async (params, context) => {
    fields(params, ["subscriptionId"]); observations.unobserve(stringParam(params, "subscriptionId", 128), context.connectionId); return null;
  });
  add("approvals.list", async (params) => {
    fields(params, ["sessionId"]); return approvals.list(params.sessionId === undefined ? undefined : stringParam(params, "sessionId", 128));
  });
  add("approvals.decide", async (params, context) => {
    if (context.peer?.direction === "acceptor") throw new HostError("FORBIDDEN", "Cannot answer in reverse");
    const { kind } = params;
    fields(params, ["sessionId", "requestId", "kind", ...(kind === "session" ? ["suggestionId"] : kind === "deny" ? ["reason"] : [])]);
    if (kind !== "once" && kind !== "session" && kind !== "deny" && kind !== "full-access")
      throw new HostRequestError("Invalid approval decision");
    const sessionId = stringParam(params, "sessionId", 128), requestId = stringParam(params, "requestId", 128);
    const reason = params.reason === undefined ? undefined : stringParam(params, "reason", 4000);
    const answer: HostParams<"approvals.decide"> = kind === "session"
      ? { sessionId, requestId, kind, suggestionId: stringParam(params, "suggestionId", 128) }
      : kind === "deny" ? { sessionId, requestId, kind, ...(reason ? { reason } : {}) } : { sessionId, requestId, kind };
    const session = await options.application.inspectSession?.(sessionId);
    const binding = session?.space?.binding;
    if (binding) {
      if (!registry.peerAccess?.commitApproval) throw new HostError("MISSING_CAPABILITY", "Member approval unavailable");
      return registry.peerAccess.commitApproval({ binding, answer, current: session.permissionMode,
        prepare: () => approvals.prepareMember(answer, session.throughJournalSeq) });
    }
    if (kind === "full-access") throw new HostRequestError("Only visiting members support full-access decisions");
    approvals.decide(sessionId, requestId, kind, answer.kind === "session" ? answer.suggestionId : undefined, reason);
    return null;
  });
});
