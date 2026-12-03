import { notImplementedService, type RosterService } from "@actspace/shared";

/** 骨架：名册服务能装载，方法先抛「还没实现」。D1 在这个文件里换成真实现（agent.json 存取、会话对照表）。 */
export function createRosterSkeleton(): RosterService {
  return notImplementedService<RosterService>("roster", {
    list: "async",
    get: "async",
    detail: "async",
    create: "async",
    update: "async",
    promote: "async",
    delete: "async",
    deleteLocal: "async",
    agentOfSession: "async",
    ownerOf: "sync",
    trackSession: "sync",
    sessionsOf: "async",
    observe: "sync",
  }, { observe: () => () => undefined });
}
