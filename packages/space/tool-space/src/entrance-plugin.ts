import { EntranceError, LOCAL_ENTRANCE_SERVICE, type LocalEntranceService } from "@actspace/local-entrance";
import { getService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import type { ContextTextsService } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { TOOL_SPACE_BOARD_VIEW, TOOL_SPACE_DELIVERY_VIEW, TOOL_SPACE_SPACE_VIEW } from "./service-keys.js";
import { createSpaceOperations } from "./tools.js";
import { TEXTS } from "./texts.js";

export const inject = Object.freeze(["local.entrance", "space.service", "space.board", "context.texts"]);
type DeliveryService = { recordDelivery(input: { sessionId: string; path: string; description?: string }): Promise<{ deliveryId: string; path: string }> };
export function registerSpaceEntrance(entrance: LocalEntranceService, spaces: Parameters<typeof createSpaceOperations>[0]["spaces"] & DeliveryService, board: Parameters<typeof createSpaceOperations>[0]["board"], getText?: Parameters<typeof createSpaceOperations>[1]): () => void {
  const operations = createSpaceOperations({ spaces, board }, getText);
  const methods = {
    "space.message": (args: Record<string, RuntimeJsonValue>, sessionId: string) => operations.run("message_agents", args, sessionId),
    "space.board.read": (args: Record<string, RuntimeJsonValue>, sessionId: string) => operations.run("board_read", args, sessionId),
    "space.board.update-task": (args: Record<string, RuntimeJsonValue>, sessionId: string) => operations.run("board_update", { ...args, op: "update_task" }, sessionId),
    "space.board.post-notice": (args: Record<string, RuntimeJsonValue>, sessionId: string) => operations.run("board_update", { ...args, op: "post_notice" }, sessionId),
    "space.board.withdraw-notice": (args: Record<string, RuntimeJsonValue>, sessionId: string) => operations.run("board_update", { ...args, op: "withdraw_notice" }, sessionId),
    "space.present": async (args: Record<string, RuntimeJsonValue>, sessionId: string) => {
      if (typeof args.path !== "string" || !args.path.trim() || (args.description !== undefined && typeof args.description !== "string")) throw new EntranceError("BAD_REQUEST", "交付需要文件路径，可附说明。");
      return spaces.recordDelivery({ sessionId, path: args.path, ...(typeof args.description === "string" ? { description: args.description } : {}) });
    },
  };
  const allowed: Record<keyof typeof methods, string[]> = {
    "space.message": ["to", "text"], "space.board.read": ["section", "assignee", "status", "includeWithdrawn"],
    "space.board.update-task": ["taskId", "status", "note"], "space.board.post-notice": ["text"],
    "space.board.withdraw-notice": ["noticeId"], "space.present": ["path", "description"],
  };
  const removers: Array<() => void> = [];
  try {
    for (const [method, handler] of Object.entries(methods)) removers.push(entrance.register(method, async (params, caller) => {
      if (caller.kind !== "member") throw new EntranceError("MEMBER_ONLY", "这条命令需要 Space 成员身份。");
      if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).some(key => !allowed[method as keyof typeof methods].includes(key))) throw new EntranceError("BAD_REQUEST", "参数格式不正确。");
      try { return await handler(params as Record<string, RuntimeJsonValue>, caller.sessionId); }
      catch (error) {
        if (error instanceof Error && "code" in error && typeof error.code === "string") throw new EntranceError(error.code, error.message);
        throw error;
      }
    }));
  } catch (error) { for (const remove of removers.reverse()) remove(); throw error; }
  return () => { for (const remove of removers.reverse()) remove(); };
}
export function apply(ctx: CordisContext): void {
  const entrance = getService(ctx, LOCAL_ENTRANCE_SERVICE);
  if (!entrance) return;
  const spaces = requireService(ctx, TOOL_SPACE_SPACE_VIEW, "Space entrance");
  const deliveries = requireService(ctx, TOOL_SPACE_DELIVERY_VIEW, "Space entrance");
  const board = requireService(ctx, TOOL_SPACE_BOARD_VIEW, "Space entrance");
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Space entrance");
  if (!ctx.effect) throw new Error("Space entrance requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry), "space-entrance.text");
  ctx.effect(() => registerSpaceEntrance(entrance, { ...spaces, recordDelivery: input => deliveries.recordDelivery(input), sessionContext: id => spaces.sessionContext(id), deliver: request => spaces.deliver(request), addMember: (id, input) => spaces.addMember(id, input), suggestKeep: (id, agentId) => spaces.suggestKeep(id, agentId) }, board, (id, vars) => texts.get(id, vars)), "space-entrance.methods");
}
