import { isValidToolName, TOOL_NAME_MAX_LENGTH } from "@actspace/tool-runtime";
import { hostname } from "node:os";
import { isRuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, isRecord, integerParam, stringParam, type HandDecision, HAND_EVALUATION_TTL_MS, type HandCallParams, type HandEvaluateParams } from "@actspace/shared/host-protocol";
import type { HostHandPort } from "../hand-port.js";

import { defineHostPlugin, fields, type Params } from "./plugin.js";

function readDecision(value: unknown): HandDecision {
  if (!isRecord(value)) throw new HostRequestError("Invalid hand decision");
  const digest = stringParam(value, "digest", 128);
  const { kind } = value;
  if (kind === "unneeded") {
    fields(value, ["kind", "digest"]);
    return { kind, digest };
  }
  if (kind !== "manual" && kind !== "auto") throw new HostRequestError("Invalid decision kind");
  fields(value, ["kind", "digest", "askedAt", "decidedAt"]);
  const askedAt = integerParam(value, "askedAt", Number.MAX_SAFE_INTEGER);
  const decidedAt = integerParam(value, "decidedAt", Number.MAX_SAFE_INTEGER);
  if (decidedAt < askedAt || decidedAt - askedAt >= HAND_EVALUATION_TTL_MS)
    throw new HostRequestError("Invalid approval interval");
  return { kind, digest, askedAt, decidedAt };
}

const PERMISSION_MODES = ["default", "full-access", "auto-review"] as const;
function permissionMode(params: Params): HandEvaluateParams["permissionMode"] {
  if (!(PERMISSION_MODES as readonly unknown[]).includes(params.permissionMode)) throw new HostRequestError("Invalid permissionMode");
  return params.permissionMode as HandEvaluateParams["permissionMode"];
}
function toolName(params: Params) {
  const name = stringParam(params, "toolName", TOOL_NAME_MAX_LENGTH);
  if (!isValidToolName(name)) throw new HostRequestError("Invalid toolName");
  return name;
}
function handArguments(params: Params): HandEvaluateParams["arguments"] {
  if (!isRecord(params.arguments) || !isRuntimeJsonValue(params.arguments)) throw new HostRequestError("Invalid arguments");
  return params.arguments;
}

export const handPlugin = defineHostPlugin("hand", ({ add, options, registry }) => {
  function ceiling(id: string, remoteHostId: string) {
    return Object.assign(() => {
      const policy = registry.peerAccess?.policy(id);
      if (!policy?.tools) throw new HostError("FORBIDDEN", "Tool sharing disabled");
      return policy.permissionCeiling;
    }, { localHostId: registry.hostId, remoteHostId });
  }
  function hand(): HostHandPort {
    if (!options.hand) throw new HostError("FORBIDDEN", "This Host does not provide hand tools");
    return options.hand;
  }
  if (options.hand) add("hand.tools", async (params) => {
    fields(params, []);
    return { ...await hand().tools(), hostName: options.hostName ?? options.config.hostName ?? hostname(),
      platform: { os: process.platform, arch: process.arch } };
  });
  if (options.hand) add("hand.evaluate", async (params, context) => {
    fields(params, ["sessionId", "callId", "toolName", "arguments", "permissionMode"]);
    const input: HandEvaluateParams = { callId: stringParam(params, "callId", 128), sessionId: stringParam(params, "sessionId", 128), toolName: toolName(params), arguments: handArguments(params), permissionMode: permissionMode(params) };
    return context.peer ? hand().evaluate(context.deviceId, input, ceiling(context.deviceId, context.peer.hostId))
      : hand().evaluate(context.deviceId, input);
  });
  if (options.hand) add("hand.call", async (params, context) => {
    fields(params, ["sessionId", "callId", "turnId", "stepId", "agentRunId", "toolName", "arguments", "permissionMode", "evaluationId", "decision", "sessionGrant"]);
    const decision = readDecision(params.decision);
    let sessionGrant: HandCallParams["sessionGrant"];
    if (params.sessionGrant !== undefined) {
      if (!isRecord(params.sessionGrant)) throw new HostRequestError("Invalid sessionGrant");
      fields(params.sessionGrant, ["suggestionId"]);
      sessionGrant = { suggestionId: stringParam(params.sessionGrant, "suggestionId", 128) };
      if (decision.kind !== "manual") throw new HostRequestError("A session grant needs manual approval");
    }
    const input: HandCallParams = {
      sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128), turnId: stringParam(params, "turnId", 128), stepId: stringParam(params, "stepId", 128),
      ...(params.agentRunId === undefined ? {} : { agentRunId: stringParam(params, "agentRunId", 128) }),
      toolName: toolName(params), arguments: handArguments(params), permissionMode: permissionMode(params), evaluationId: stringParam(params, "evaluationId", 128), decision,
      ...(sessionGrant ? { sessionGrant } : {}),
    };
    return context.peer ? hand().call(context.deviceId, input, ceiling(context.deviceId, context.peer.hostId))
      : hand().call(context.deviceId, input);
  });
  if (options.hand) add("hand.readOutput", async (params, context) => {
    fields(params, ["sessionId", "id", "offset", "length"]);
    if (!options.readHandOutput) throw new HostError("MISSING_CAPABILITY", "No output store");
    if (params.length === 0) throw new HostRequestError("Empty output range");
    return hand().readOutput(context.deviceId, {
      sessionId: stringParam(params, "sessionId", 128), id: stringParam(params, "id", 1024),
      ...(params.offset === undefined ? {} : { offset: integerParam(params, "offset", Number.MAX_SAFE_INTEGER) }),
      ...(params.length === undefined ? {} : { length: integerParam(params, "length", 65536) }),
    }, options.readHandOutput);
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
