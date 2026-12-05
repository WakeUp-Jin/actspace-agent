import { lstat, realpath } from "node:fs/promises";
import * as nodePath from "node:path";
import { isAbsolute, join } from "node:path";
import type { BrowserWindow } from "electron";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import {
  SpaceCallError,
  SpaceServiceError,
  homePath,
  isLexicallyInside,
  isSpaceId,
  toSpaceCallFailure,
  type AgentCreateRequest,
  type AgentPatch,
  type SpaceCallResult,
  type SpacePatch,
} from "@actspace/shared";
import { createIpcRegistrar } from "../ipc/registry";
import type { SpaceIpcServices } from "./space-services";
import type { SpaceSender, SpaceWatchHub } from "./watch-hub";

export type SpaceIpcOptions = {
  readonly getMainWindow: () => BrowserWindow | undefined;
  /** 当前运行中 Host 的服务（`DesktopRuntimeRegistry.spaceServices`）。 */
  readonly services: () => SpaceIpcServices;
  readonly hub: SpaceWatchHub;
  /** 主目录；库文件在 `<dataRoot>/spaces/<spaceId>/library/` 下。 */
  readonly dataRoot: string;
  /** 在 Finder 里显示一个文件（Electron `shell.showItemInFolder`）。 */
  readonly showItemInFolder: (path: string) => void;
};

/** 往主窗口发名册、Space 列表、单个 Space 的推送（窗口不在或已销毁就丢掉）。 */
export function createSpaceSender(getMainWindow: () => BrowserWindow | undefined): SpaceSender {
  const live = () => { const window = getMainWindow(); return window && !window.isDestroyed() ? window : undefined; };
  return {
    agents: (push) => { live()?.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentsChanged, push); },
    spaces: (push) => { live()?.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.spacesChanged, push); },
    space: (push) => { live()?.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.spaceChanged, push); },
  };
}

const NOT_STARTED = (what: string) => new SpaceCallError("UNAVAILABLE", `Harness 还没有启动，现在不能使用${what}。`);

/** 库文件的路径：`SpaceLibraryEntry.path`（相对库目录、`/` 分段）。拒绝绝对路径、`..`、空段、反斜杠。 */
export function librarySegments(path: string): string[] | undefined {
  if (path.includes("\\") || path.includes("\0") || isAbsolute(path)) return undefined;
  const segments = path.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..") ? segments : undefined;
}

/**
 * 名册、Space、订阅三个域的 IPC。每个 invoke 把服务的错误转成 `{ ok: false, code, message }`（`SpaceServiceError` 按 `code` 字段识别，
 * 运行时是动态加载的，`instanceof` 不可靠）；Host 没起来是 `UNAVAILABLE`。
 *
 * 密钥：界面提交的明文原样交给服务；服务返回里的 `generatedSecret` 原样回给界面那一次。这里不缓存、不记日志、
 * 不在错误里拼入入参。
 */
export function registerSpaceIpc(options: SpaceIpcOptions): { readonly dispose: () => void } {
  const ipc = createIpcRegistrar({ getWindow: () => options.getMainWindow() ?? null, untrustedMessage: "无效的 Space 请求来源。" });
  const roster = () => options.services().roster ?? (() => { throw NOT_STARTED("名册"); })();
  const space = () => options.services().space ?? (() => { throw NOT_STARTED("Space"); })();
  const board = () => options.services().board ?? (() => { throw NOT_STARTED("Space 看板"); })();
  const subscription = () => options.services().subscription ?? (() => { throw NOT_STARTED("订阅"); })();

  const call = async <T>(run: () => Promise<T> | T): Promise<SpaceCallResult<T>> => {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      return toSpaceCallFailure(error);
    }
  };

  // ---------- agents ----------
  ipc.handle(contract.agents.list, (input = {}) => call(async () => [...(await roster().list({ scope: input.scope ?? "global" }))]));
  ipc.handle(contract.agents.get, (agentId) => call(async () => (await roster().get(agentId)) ?? null));
  ipc.handle(contract.agents.detail, (agentId) => call(async () => (await roster().detail(agentId)) ?? null));
  ipc.handle(contract.agents.create, (input) => call(() => roster().create(agentCreateInput(input))));
  ipc.handle(contract.agents.update, (input) => call(() => roster().update(input.agentId, agentPatch(input.patch))));
  ipc.handle(contract.agents.promote, (input) => call(() => roster().promote(input.agentId, input.name === undefined || input.name === null ? undefined : { name: input.name })));
  ipc.handle(contract.agents.previewDelete, (agentId) => call(() => roster().previewDelete(agentId)));
  ipc.handle(contract.agents.delete, (agentId) => call(() => roster().delete(agentId)));
  ipc.handle(contract.agents.watch, (on) => call(async () => [...(await options.hub.watchAgents(on))]));

  // ---------- spaces ----------
  ipc.handle(contract.spaces.list, () => call(async () => [...(await space().list())]));
  ipc.handle(contract.spaces.get, (spaceId) => call(async () => (await space().get(spaceId)) ?? null));
  ipc.handle(contract.spaces.create, (input) => call(() => space().create({
    name: input.name,
    ...(input.instructions != null ? { instructions: input.instructions } : {}),
    ...(input.workDir != null ? { workDir: input.workDir } : {}),
    ...(input.avatar != null ? { avatar: input.avatar } : {}),
    ...(input.memberAgentIds != null ? { memberAgentIds: input.memberAgentIds } : {}),
    ...(input.coordinatorModel !== undefined ? { coordinatorModel: input.coordinatorModel } : {}),
  })));
  ipc.handle(contract.spaces.update, (input) => call(() => space().update(input.spaceId, spacePatch(input.patch))));
  // 界面只有「用户把全局 Agent 拉进来」这一种加成员：`addedBy` 固定 user，不收 `create`。
  ipc.handle(contract.spaces.addMember, (input) => call(() => space().addMember(input.spaceId, { addedBy: "user", agentId: input.agentId })));
  ipc.handle(contract.spaces.removeMember, (input) => call(() => space().removeMember(input.spaceId, input.agentId)));
  ipc.handle(contract.spaces.previewArchive, (spaceId) => call(() => space().previewArchive(spaceId)));
  ipc.handle(contract.spaces.archive, (spaceId) => call(() => space().archive(spaceId)));
  ipc.handle(contract.spaces.restore, (spaceId) => call(() => space().restore(spaceId)));
  ipc.handle(contract.spaces.previewDelete, (spaceId) => call(() => space().previewDelete(spaceId)));
  ipc.handle(contract.spaces.delete, (spaceId) => call(async () => {
    await space().delete(spaceId);
    // 库、订阅记录由服务清；这里只把还挂着的观察摘掉，避免对已删除的 Space 重复订阅。
    options.hub.unobserve(spaceId);
  }));
  ipc.handle(contract.spaces.messages, (input) => call(() => space().messages(input.spaceId, {
    ...(input.before != null ? { before: input.before } : {}),
    ...(input.limit != null ? { limit: input.limit } : {}),
  })));
  ipc.handle(contract.spaces.library, (spaceId) => call(async () => [...(await space().library(spaceId))]));
  ipc.handle(contract.spaces.revealLibraryFile, (input) => call(() => revealLibraryFile(options, space(), input.spaceId, input.path)));
  ipc.handle(contract.spaces.markViewed, (sessionId) => call(() => { space().markViewed(sessionId); }));
  ipc.handle(contract.spaces.dismissKeep, (input) => call(() => space().dismissKeep(input.spaceId, input.agentId)));
  ipc.handle(contract.spaces.board, (spaceId) => call(() => board().read(spaceId)));
  ipc.handle(contract.spaces.watchList, (on) => call(async () => [...(await options.hub.watchList(on))]));
  ipc.handle(contract.spaces.observe, (spaceId) => call(() => options.hub.observe(spaceId)));
  ipc.handle(contract.spaces.unobserve, (spaceId) => call(() => { options.hub.unobserve(spaceId); }));

  // ---------- subscriptions ----------
  ipc.handle(contract.subscriptions.list, (spaceId) => call(async () => [...(await subscription().list(spaceId))]));
  ipc.handle(contract.subscriptions.create, (input) => call(() => subscription().create(input.spaceId, input.input)));
  ipc.handle(contract.subscriptions.update, (input) => call(() => subscription().update(input.spaceId, input.subscriptionId, input.patch)));
  ipc.handle(contract.subscriptions.delete, (input) => call(() => subscription().delete(input.spaceId, input.subscriptionId)));
  ipc.handle(contract.subscriptions.test, (input) => call(() => subscription().test(input.source, input.input)));
  ipc.handle(contract.subscriptions.sources, () => call(() => [...subscription().sources()]));
  ipc.handle(contract.subscriptions.listChannels, () => call(async () => [...(await subscription().listChannels())]));
  ipc.handle(contract.subscriptions.saveChannel, (input) => call(() => subscription().saveChannel(input)));
  ipc.handle(contract.subscriptions.deleteChannel, (channelId) => call(() => subscription().deleteChannel(channelId)));
  ipc.handle(contract.subscriptions.routeTargets, (input) => call(async () => [...(await subscription().routeTargets(input))]));
  ipc.handle(contract.subscriptions.listProposals, (spaceId) => call(async () => [...(await subscription().listProposals(spaceId))]));
  ipc.handle(contract.subscriptions.decideProposal, (input) => call(() => subscription().decideProposal(input.spaceId, input.proposalId, input.decision)));
  ipc.handle(contract.subscriptions.retryReply, (input) => call(() => subscription().retryReply(input)));

  return { dispose: () => ipc.dispose() };
}

/** 只挑界面能给的字段：scope、origin、id 由服务定（用户新建的一定是全局、origin 为 user）。 */
function agentCreateInput(input: AgentCreateRequest) {
  return {
    name: input.name,
    ...(input.description != null ? { description: input.description } : {}),
    ...(input.avatar != null ? { avatar: input.avatar } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
  };
}

function agentPatch(patch: AgentPatch): AgentPatch {
  return {
    ...(patch.name != null ? { name: patch.name } : {}),
    ...(patch.description != null ? { description: patch.description } : {}),
    ...(patch.avatar != null ? { avatar: patch.avatar } : {}),
    ...(patch.model !== undefined ? { model: patch.model } : {}),
  };
}

function spacePatch(patch: SpacePatch): SpacePatch {
  return {
    ...(patch.name != null ? { name: patch.name } : {}),
    ...(patch.instructions != null ? { instructions: patch.instructions } : {}),
    ...(patch.workDir !== undefined ? { workDir: patch.workDir } : {}),
    ...(patch.avatar != null ? { avatar: patch.avatar } : {}),
    ...(patch.coordinatorModel !== undefined ? { coordinatorModel: patch.coordinatorModel } : {}),
    ...(patch.memberPermission !== undefined ? { memberPermission: patch.memberPermission } : {}),
  };
}

/**
 * 在 Finder 里显示库里的一个文件。路径要同时满足：在服务列出的库文件里、分段干净、解析后（含符号链接）仍在库目录内。
 * 通过 `showItemInFolder` 只是「显示」，不打开、不执行。
 */
async function revealLibraryFile(options: SpaceIpcOptions, service: NonNullable<SpaceIpcServices["space"]>, spaceId: string, path: string): Promise<void> {
  if (!isSpaceId(spaceId)) throw new SpaceServiceError("INVALID_ARGUMENT", "Space id 不合法。");
  const segments = librarySegments(path);
  if (!segments) throw new SpaceServiceError("INVALID_ARGUMENT", "库文件路径不合法：要相对库目录，不能含 .. 或空段。");
  const listed = await service.library(spaceId);
  if (!listed.some((entry) => entry.path === path)) throw new SpaceServiceError("NOT_FOUND", `库里没有这个文件：${path}。`);
  const root = homePath(options.dataRoot, "spaces", spaceId, "library");
  const target = join(root, ...segments);
  try {
    const [realRoot, realTarget, stat] = await Promise.all([realpath(root), realpath(target), lstat(target)]);
    if (!isLexicallyInside(nodePath, realRoot, realTarget, { includeRoot: false })) {
      throw new SpaceServiceError("INVALID_ARGUMENT", "库文件路径不合法：指向库目录之外。");
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new SpaceServiceError("NOT_FOUND", `库里没有这个文件：${path}。`);
    options.showItemInFolder(realTarget);
  } catch (error) {
    if (error instanceof SpaceServiceError) throw error;
    throw new SpaceServiceError("NOT_FOUND", `库里没有这个文件：${path}。`);
  }
}
