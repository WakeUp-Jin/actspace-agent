import { notImplementedService, type SpaceService } from "@actspace/shared";

/**
 * 骨架：Space 服务能装载，方法先抛「还没实现」。E 在这个文件里换成真实现（成员、消息流水、投递、归档删除）。
 * `sessionContext` 现在回答「不在任何 Space 里」，和没有 Space 时的真实行为一致。
 */
export function createSpaceSkeleton(): SpaceService {
  return notImplementedService<SpaceService>("space", {
    list: "async",
    get: "async",
    create: "async",
    update: "async",
    addMember: "async",
    removeMember: "async",
    previewArchive: "async",
    archive: "async",
    restore: "async",
    previewDelete: "async",
    delete: "async",
    messages: "async",
    library: "async",
    deliver: "async",
    suggestKeep: "async",
    sessionContext: "sync",
    observe: "sync",
  }, { sessionContext: () => undefined, observe: () => () => undefined });
}
