import { HostError, parseFilesPlaceParams, parseDeskReplyParams, type FilesPlaceResult, integerParam, stringParam } from "@actspace/shared/host-protocol";
import type { HostDesk } from "../desk.js";
import { placeReceivedFile } from "../received.js";

import { defineHostPlugin, fields, workspace, type Params } from "./plugin.js";

export const artifactsPlugin = defineHostPlugin("artifacts", ({ add, options }) => {
  const { application: app, uploads } = options;
function parseFilesPlaceParamsStrict(params: Params) {
  fields(params, ["uploadId", "sessionId", "name"]);
  return parseFilesPlaceParams(params);
}
function deskReplyInput(params: Params): Params {
  fields(params, ["callId", "result", "error"]);
  return params;
}
  function desk(): HostDesk {
    if (!options.desk) throw new HostError("FORBIDDEN", "This Host does not serve Space members");
    return options.desk;
  }
  /** 电脑发来的文件：把上传完成的暂存复制进成员会话工作区的 `actspace-received/<Space 名>/`，删暂存，返回路径。 */
  async function place(input: ReturnType<typeof parseFilesPlaceParams>, deviceId: string): Promise<FilesPlaceResult> {
    desk();
    const snapshot = await app.inspectSession(input.sessionId);
    if (!snapshot.space || !snapshot.workspaceRoot || !await workspace(options).registered(snapshot.workspaceRoot)) throw new HostError("FORBIDDEN", "Not a Space member session in a published workspace");
    const member = await options.spaceMembers?.get(input.sessionId);
    if (!member) throw new HostError("FORBIDDEN", "Space of this member session is unknown");
    const path = await uploads.take(deviceId, input.sessionId, input.uploadId, source => placeReceivedFile({ workspaceRoot: snapshot.workspaceRoot!, spaceName: member.spaceName, name: input.name, source }));
    return { path };
  }
  add("uploads.begin", async (params, context) => {
    fields(params, ["sessionId", "name", "size", "sha256"]); const sessionId = stringParam(params, "sessionId", 128); await app.inspectSession(sessionId);
    return uploads.begin({ deviceId: context.deviceId, sessionId, name: stringParam(params, "name", 255), size: integerParam(params, "size", 20 * 1024 * 1024), sha256: stringParam(params, "sha256", 64) });
  });
  add("uploads.status", async (params, context) => {
    fields(params, ["sessionId", "uploadId"]); return uploads.status(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
  });
  add("uploads.write", async (params, context) => {
    fields(params, ["sessionId", "uploadId", "offset", "data", "sha256"]); return uploads.write(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128), integerParam(params, "offset", 20 * 1024 * 1024), stringParam(params, "data", 350000), stringParam(params, "sha256", 64));
  });
  add("uploads.finish", async (params, context) => {
    fields(params, ["sessionId", "uploadId"]); return uploads.finish(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
  });
  add("uploads.abort", async (params, context) => {
    fields(params, ["sessionId", "uploadId"]); await uploads.abort(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
    return null;
  });
  if (options.artifacts) add("files.reference", async (params) => {
    fields(params, ["sessionId", "path"]);
    const sessionId = stringParam(params, "sessionId", 128), snapshot = await app.inspectSession(sessionId);
    if (!options.artifacts || !snapshot.workspaceRoot || !await workspace(options).registered(snapshot.workspaceRoot)) throw new HostError("FORBIDDEN", "Session workspace is not published");
    return options.artifacts.reference(sessionId, snapshot.workspaceRoot, stringParam(params, "path", 4096));
  });
  if (options.resolveArtifact) add("artifacts.resolvePath",async params=>{
    fields(params,["sessionId","artifactId"]);
    const {path}=await options.resolveArtifact!(stringParam(params,"sessionId",128),stringParam(params,"artifactId",128));
    return {path};
  });
  if (options.artifacts) add("artifacts.describe", async (params) => {
    fields(params, ["sessionId", "artifactId"]); return options.artifacts!.describe(stringParam(params, "sessionId", 128), stringParam(params, "artifactId", 128));
  });
  if (options.artifacts) add("artifacts.read", async (params) => {
    fields(params, ["sessionId", "artifactId", "offset", "length"]); return options.artifacts!.read(stringParam(params, "sessionId", 128), stringParam(params, "artifactId", 128), integerParam(params, "offset", Number.MAX_SAFE_INTEGER), integerParam(params, "length", 262144));
  });
  if (options.desk) add("files.place", async (params, context) => {
    return place(parseFilesPlaceParamsStrict(params), context.deviceId);
  });
  if (options.desk) add("desk.reply", async (params, context) => {
    desk().reply(parseDeskReplyParams(deskReplyInput(params),id=>desk().lookup(id,context.deviceId)), context.deviceId); return null;
  });
  if (options.desk) add("desk.pending", async (params, context) => {
    fields(params, []); return desk().pending(context.deviceId);
  });
});
