import { hostname } from "node:os";
import { HostRequestError, stringParam, type HostDescribeResult } from "@actspace/shared/host-protocol";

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
      capabilities: { terminal: false, gitReview: !!registry.capabilities()["review.getSnapshot"], browser: !!registry.capabilities()["browserBridge.getStatus"], ...(options.hand ? { hand: true } : {}), panels: true, ...(options.desk ? { spaceMember: true } : {}) },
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
  add("approvals.decide", async (params) => {
    fields(params, ["sessionId", "requestId", "kind", ...(params.kind === "session" ? ["suggestionId"] : params.kind === "deny" ? ["reason"] : [])]);
    if (params.kind !== "once" && params.kind !== "session" && params.kind !== "deny") throw new HostRequestError("Invalid approval decision");
    approvals.decide(stringParam(params, "sessionId", 128), stringParam(params, "requestId", 128), params.kind, params.kind !== "session" ? undefined : stringParam(params, "suggestionId", 128), params.reason === undefined ? undefined : stringParam(params, "reason", 4000)); return null;
  });
});
