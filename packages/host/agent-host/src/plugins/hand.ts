import { isRuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, isRecord, stringParam, type HandCallParams, type HandEvaluateParams } from "@actspace/shared/host-protocol";
import type { HostHandPort } from "../hand-port.js";

import { defineHostPlugin, fields, type Params } from "./plugin.js";

export const handPlugin = defineHostPlugin("hand", ({ add, options, registry }) => {
  function ceiling(id: string) {
    return () => {
      const policy = registry.peerAccess?.policy(id);
      if (policy && !policy.tools) throw new HostError("FORBIDDEN", "Tool sharing disabled");
      return policy?.permissionCeiling ?? "default";
    };
  }
const PERMISSION_MODES = ["default", "full-access", "auto-review"] as const;
function permissionMode(params: Params): HandEvaluateParams["permissionMode"] {
  if (!(PERMISSION_MODES as readonly unknown[]).includes(params.permissionMode)) throw new HostRequestError("Invalid permissionMode");
  return params.permissionMode as HandEvaluateParams["permissionMode"];
}
function handArguments(params: Params): HandEvaluateParams["arguments"] {
  if (!isRecord(params.arguments) || !isRuntimeJsonValue(params.arguments)) throw new HostRequestError("Invalid arguments");
  return params.arguments;
}
  function hand(): HostHandPort {
    if (!options.hand) throw new HostError("FORBIDDEN", "This Host does not provide hand tools");
    return options.hand;
  }
  if (options.hand) add("hand.tools", async (params) => {
    fields(params, []); return hand().tools();
  });
  if (options.hand) add("hand.evaluate", async (params, context) => {
    fields(params, ["sessionId", "toolName", "arguments", "permissionMode"]);
    const input: HandEvaluateParams = { sessionId: stringParam(params, "sessionId", 128), toolName: stringParam(params, "toolName", 128), arguments: handArguments(params), permissionMode: permissionMode(params) };
    return context.peer ? hand().evaluate(context.deviceId, input, ceiling(context.deviceId))
      : hand().evaluate(context.deviceId, input);
  });
  if (options.hand) add("hand.call", async (params, context) => {
    fields(params, ["sessionId", "callId", "turnId", "stepId", "agentRunId", "toolName", "arguments", "permissionMode", "approved", "sessionGrant"]);
    if (typeof params.approved !== "boolean") throw new HostRequestError("Invalid approved");
    let sessionGrant: HandCallParams["sessionGrant"];
    if (params.sessionGrant !== undefined) {
      if (!isRecord(params.sessionGrant)) throw new HostRequestError("Invalid sessionGrant");
      fields(params.sessionGrant, ["suggestionId"]);
      sessionGrant = { suggestionId: stringParam(params.sessionGrant, "suggestionId", 128) };
      if (!params.approved) throw new HostRequestError("A session grant needs approved");
    }
    const input: HandCallParams = {
      sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128), turnId: stringParam(params, "turnId", 128), stepId: stringParam(params, "stepId", 128),
      ...(params.agentRunId === undefined ? {} : { agentRunId: stringParam(params, "agentRunId", 128) }),
      toolName: stringParam(params, "toolName", 128), arguments: handArguments(params), permissionMode: permissionMode(params), approved: params.approved,
      ...(sessionGrant ? { sessionGrant } : {}),
    };
    return context.peer ? hand().call(context.deviceId, input, ceiling(context.deviceId))
      : hand().call(context.deviceId, input);
  });
  if (options.hand) add("hand.cancel", async (params, context) => {
    fields(params, ["sessionId", "callId"]); return hand().cancel(context.deviceId, { sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128) });
  });
  if (options.hand) add("hand.result", async (params, context) => {
    fields(params, ["sessionId", "callId"]);
    const controller = new AbortController();
    context.onClose(() => controller.abort());
    return hand().result(context.deviceId, { sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128) }, controller.signal);
  });
});
