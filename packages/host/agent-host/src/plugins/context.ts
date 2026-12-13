import { HostRequestError, integerParam, stringParam } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields, type Params } from "./plugin.js";
import { CONTEXT_BUCKET_REGISTRY } from "@actspace/shared";
import { ContextPanelService } from "./context-panel-service.js";

export const contextPlugin = defineHostPlugin("context", ({ add, options }) => {
  const panels = new ContextPanelService(options.application, options.contextHistory);
  const id = (p: Params) => stringParam(p, "sessionId", 128);
  const optional = (p: Params, key: string) => p[key] === undefined ? undefined : stringParam(p, key, 4096);
  const entry = (p: Params) => ({ sessionId: id(p), revision: stringParam(p, "revision", 256) });
  const page = (p: Params) => ({
    ...entry(p), cursor: optional(p, "cursor"),
    limit: p.limit === undefined ? undefined : integerParam(p, "limit", Number.MAX_SAFE_INTEGER),
  });
  add("sessions.describeContextPanel", async params => {
    fields(params, ["sessionId", "versionToken", "consumerId", "release", "retry"]);
    const { release, retry } = params;
    if (release !== undefined && typeof release !== "boolean" || retry !== undefined && typeof retry !== "boolean") throw new HostRequestError("Invalid panel options");
    return panels.describe({ sessionId: id(params), versionToken: optional(params, "versionToken"), consumerId: optional(params, "consumerId"), release, retry });
  });
  add("sessions.listContextPaths", async params => {
    fields(params, ["sessionId", "revision", "visibility", "cursor", "limit"]);
    const { visibility } = params;
    if (visibility !== "active" && visibility !== "sleeping") throw new HostRequestError("Invalid visibility");
    return panels.listPaths({ ...page(params), visibility });
  });
  add("sessions.listContextEntries", async params => {
    fields(params, ["sessionId", "revision", "bucket", "cursor", "limit"]);
    const bucket = CONTEXT_BUCKET_REGISTRY.find(item => item.key === params.bucket)?.key;
    if (params.bucket !== undefined && !bucket) throw new HostRequestError("Invalid bucket");
    return panels.listEntries({ ...page(params), bucket });
  });
  add("sessions.readContextEntry", async params => {
    fields(params, ["sessionId", "revision", "key", "offset"]);
    return panels.readEntry({ ...entry(params), key: stringParam(params, "key", 4096),
      offset: params.offset === undefined ? undefined : integerParam(params, "offset", Number.MAX_SAFE_INTEGER) });
  });
});
