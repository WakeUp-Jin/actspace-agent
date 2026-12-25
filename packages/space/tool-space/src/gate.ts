import type { SessionSpaceRef, SpaceRole } from "@actspace/shared";

/** 一条会话能不能用 Space 的工具和提示，以及能用哪些。没有 `space` 文件头的会话什么都没有。 */
export type SpaceToolPlan = {
  readonly active: boolean;
  readonly visitor?: boolean;
  readonly spaceId?: string;
  readonly role?: SpaceRole;
  /** 这条会话能看到的工具名。E 加消息工具、F 加看板和订阅工具时，在 `SPACE_TOOL_NAMES` 里按角色登记。 */
  readonly tools: readonly string[];
  /** 要不要给这条会话挂 Space 的系统提示段（I 写文字，登记在 `texts.ts`）。 */
  readonly prompt: boolean;
};

/** 各角色的工具名。看板的两个工具两个角色都有（权限由看板服务检查），汇报、派活、回复、提议订阅只有协调 Agent。 */
export const SPACE_TOOL_NAMES: Readonly<Record<SpaceRole, readonly string[]>> = Object.freeze({
  coordinator: Object.freeze([
    "message_agents",
    "add_member",
    "report_to_user",
    "suggest_keep",
    "board_read",
    "board_update",
    "assign_task",
    "reply_external",
    "propose_subscription",
    // 协调 Agent 常备，执行时才检查归档和开启的服务器成员。
    "send_file",
  ]),
  worker: Object.freeze(["message_agents", "board_read", "board_update"]),
});

/** 只有协调 Agent 能用的工具：Worker 直接调用执行器也会被拒绝。 */
export const COORDINATOR_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "add_member",
  "report_to_user",
  "suggest_keep",
  "assign_task",
  "reply_external",
  "propose_subscription",
  "send_file",
]);

/**
 * 读自己记录的工具：不属于 Space，按会话有没有 `ownerAgentId` 放开（包括不在 Space 里的 Agent 直聊）。
 * 默认实例沿用底座组合，不开放历史工具。
 */
export const HISTORY_TOOL_NAME = "session_history";

export const NO_SPACE_TOOLS: SpaceToolPlan = Object.freeze({ active: false, tools: Object.freeze([]), prompt: false });
const OWNED_ONLY: SpaceToolPlan = Object.freeze({
  active: false,
  tools: Object.freeze([HISTORY_TOOL_NAME]),
  prompt: false,
});

/**
 * 判断只看文件头的 `space` 字段（不可变，创建会话时写入）和名册里的「会话 → Agent」对照表（内存），不读 Journal，也不问 Space 服务：
 * 没有这个字段，Space 的工具和提示都不加，对话里也不会多出一个字。
 */
export function spaceToolPlan(space: SessionSpaceRef | undefined, owned = false): SpaceToolPlan {
  if (space === undefined) return owned ? OWNED_ONLY : NO_SPACE_TOOLS;
  return Object.freeze({
    active: true,
    spaceId: space.spaceId,
    role: space.role,
    tools: owned ? [...SPACE_TOOL_NAMES[space.role], HISTORY_TOOL_NAME] : SPACE_TOOL_NAMES[space.role],
    prompt: true,
  });
}
