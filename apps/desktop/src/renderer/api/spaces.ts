import type {
  AddMemberResult,
  BoardSnapshot,
  SpaceArchivePreview,
  SpaceChange,
  SpaceCreateInput,
  SpaceDeletePreview,
  SpaceDetail,
  SpaceLibraryEntry,
  SpaceListChange,
  SpaceMemberPermissionReceipt,
  SpaceMessagePage,
  SpaceMessagePageQuery,
  SpacePatch,
  SpaceRecord,
  SpaceStats,
  SpaceSendMemberReceipt,
  SpaceStopMemberReceipt,
  SpaceSummary,
  Unsubscribe,
} from "@actspace/shared";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import { getBridge } from "./bridge";
import { startSpaceWatch, unwrapSpaceCall, type SpaceWatchHandlers } from "./space-call";

/**
 * Space。每个函数失败时抛 `SpaceCallError`（`error.code`：NOT_FOUND、ARCHIVED、NOT_MEMBER、CONFLICT、UNAVAILABLE ……）。
 * 「留下」一个局部 Agent 是 `agents` 的 `promoteAgent`；这里的 `dismissKeep` 是「不用」。
 */

export async function listSpaces(): Promise<SpaceSummary[]> {
  return unwrapSpaceCall(getBridge().spaces.list());
}

export async function getSpace(spaceId: string): Promise<SpaceDetail | null> {
  return unwrapSpaceCall(getBridge().spaces.get(spaceId));
}

export async function createSpace(input: SpaceCreateInput): Promise<SpaceDetail> {
  return unwrapSpaceCall(getBridge().spaces.create(input));
}

export async function updateSpace(spaceId: string, patch: SpacePatch): Promise<SpaceRecord> {
  return unwrapSpaceCall(getBridge().spaces.update({ spaceId, patch }));
}

/** 把一个全局 Agent 拉进 Space（用户加的；协调 Agent 新建局部 Agent 不经界面）。 */
export async function addSpaceMember(spaceId: string, agentId: string): Promise<AddMemberResult> {
  return unwrapSpaceCall(getBridge().spaces.addMember({ spaceId, agentId }));
}

/** 服务器成员在这个 Space 里当 Agent（`agent`）还是只当手（`hand`）；下一轮生效。 */
export async function setSpaceServerMode(spaceId: string, agentId: string, mode: "agent" | "hand"): Promise<void> {
  return unwrapSpaceCall(getBridge().spaces.setServerMode({ spaceId, agentId, mode }));
}

/** 在成员面板里给成员发一句话：由所属 Space 发起一次调用，重试沿用同一个 `requestId`。 */
export async function sendSpaceMember(spaceId: string, agentId: string, input: string, requestId: string): Promise<SpaceSendMemberReceipt> {
  return unwrapSpaceCall(getBridge().spaces.sendMember({ spaceId, agentId, input, requestId }));
}

/** 停止成员：不传 `callId` 停整个成员未完成的调用，传了只停那一次。 */
export async function stopSpaceMember(spaceId: string, agentId: string, callId?: string): Promise<SpaceStopMemberReceipt> {
  return unwrapSpaceCall(getBridge().spaces.stopMember({ spaceId, agentId, ...(callId ? { callId } : {}) }));
}

/** 改成员自己的权限；`version` 是界面看到的当前版本，回执里的 `permissionMode` 和 `version` 才是实际生效的。 */
export async function setSpaceMemberPermission(spaceId: string, agentId: string, permissionMode: PermissionMode, version: number): Promise<SpaceMemberPermissionReceipt> {
  return unwrapSpaceCall(getBridge().spaces.setMemberPermission({ spaceId, agentId, permissionMode, version }));
}

export async function removeSpaceMember(spaceId: string, agentId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().spaces.removeMember({ spaceId, agentId }));
}

/** 归档前提示有几个 Agent 正在跑。 */
export async function previewArchiveSpace(spaceId: string): Promise<SpaceArchivePreview> {
  return unwrapSpaceCall(getBridge().spaces.previewArchive(spaceId));
}

export async function archiveSpace(spaceId: string): Promise<SpaceRecord> {
  return unwrapSpaceCall(getBridge().spaces.archive(spaceId));
}

export async function restoreSpace(spaceId: string): Promise<SpaceRecord> {
  return unwrapSpaceCall(getBridge().spaces.restore(spaceId));
}

/** 删除前列出会一起消失的局部 Agent（交付的文件在工作目录里，不会被删，不列）。 */
export async function previewDeleteSpace(spaceId: string): Promise<SpaceDeletePreview> {
  return unwrapSpaceCall(getBridge().spaces.previewDelete(spaceId));
}

export async function deleteSpace(spaceId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().spaces.delete(spaceId));
}

/** 消息流水，最新的在前翻：下一页把上一页的 `nextBefore` 当 `before`。 */
export async function listSpaceMessages(spaceId: string, query: SpaceMessagePageQuery = {}): Promise<SpaceMessagePage> {
  return unwrapSpaceCall(getBridge().spaces.messages({ spaceId, ...query }));
}

/**
 * 整个 Space 的统计（右栏「统计」标签）：花费、干活时长、消息往来、看板、工具、模型。
 * 主进程读统计库的索引、消息记录的计数和看板，不读会话日志；没有推送，打开时读一次，有变化时界面自己重读（最多 5 秒一次）。
 */
export async function getSpaceStats(spaceId: string): Promise<SpaceStats> {
  return unwrapSpaceCall(getBridge().spaces.stats(spaceId));
}

/** 库 = 这个 Space 交付过（`present`）的文件，同一个绝对路径一项，最近交付的在前；`exists` 为 false 表示文件已被删或挪走。 */
export async function listSpaceLibrary(spaceId: string): Promise<SpaceLibraryEntry[]> {
  return unwrapSpaceCall(getBridge().spaces.library(spaceId));
}

/** 在 Finder 里显示库里的一个文件；`path` 是 `SpaceLibraryEntry.path`（绝对路径，主进程只认交付记录里有的）。 */
export async function revealSpaceLibraryFile(spaceId: string, path: string): Promise<void> {
  return unwrapSpaceCall(getBridge().spaces.revealLibraryFile({ spaceId, path }));
}

/** 用户打开了某个成员（或协调 Agent）的标签：「有结果」回到空闲（后端落盘，重启后保留）。`viewId`：本机会话的编号，远程成员传绑定的 `memberId`。 */
export async function markSpaceViewed(spaceId: string, viewId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().spaces.markViewed({ spaceId, viewId }));
}

/** 对「留下」卡片点「不用」；之后 `space-changed` 带新的 `keepSuggested`。 */
export async function dismissSpaceKeep(spaceId: string, agentId: string): Promise<void> {
  return unwrapSpaceCall(getBridge().spaces.dismissKeep({ spaceId, agentId }));
}

export async function getSpaceBoard(spaceId: string): Promise<BoardSnapshot> {
  return unwrapSpaceCall(getBridge().spaces.board(spaceId));
}

/**
 * 订阅 Space 列表（左栏分区）：先给现状（含已归档的），之后推 added / updated / removed。
 * `awaitingDecision` 变化也会推一条 updated。返回取消函数。
 */
export function watchSpaceList(handlers: SpaceWatchHandlers<SpaceSummary[], SpaceListChange>): Unsubscribe {
  return startSpaceWatch({
    key: "spaces",
    listen: (listener) => getBridge().events.spacesChanged(listener),
    start: () => unwrapSpaceCall(getBridge().spaces.watchList(true)),
    stop: () => getBridge().spaces.watchList(false),
    handlers,
  });
}

/**
 * 订阅一个 Space：先给现状（`SpaceDetail`，没有这个 Space 时是 `null`），之后推 `SpaceChange`
 * （space-changed、members-changed、member-status、board-changed、library-changed、message、subscription、keep-suggested）。
 * 可以同时订阅几个 Space；返回取消函数。
 */
export function observeSpace(spaceId: string, handlers: SpaceWatchHandlers<SpaceDetail | null, SpaceChange>): Unsubscribe {
  return startSpaceWatch({
    key: `space:${spaceId}`,
    listen: (listener) => getBridge().events.spaceChanged((push) => {
      if (push.spaceId !== spaceId) return;
      listener(push.type === "resync" ? { type: "resync" } : { type: "change", change: push.change });
    }),
    start: () => unwrapSpaceCall(getBridge().spaces.observe(spaceId)),
    stop: () => getBridge().spaces.unobserve(spaceId),
    handlers,
  });
}
