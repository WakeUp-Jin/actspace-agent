import { notImplementedService, type SpaceBoardService } from "@actspace/shared";

/** 骨架：看板服务能装载，方法先抛「还没实现」。F 在这个文件里换成真实现（board.jsonl、权限检查、通知摘要）。 */
export function createBoardSkeleton(): SpaceBoardService {
  return notImplementedService<SpaceBoardService>("space-board", {
    read: "async",
    addTask: "async",
    updateTask: "async",
    postNotice: "async",
    withdrawNotice: "async",
    openTasksOf: "async",
    noticeDigest: "sync",
    observe: "sync",
    forget: "async",
  }, { observe: () => () => undefined });
}
