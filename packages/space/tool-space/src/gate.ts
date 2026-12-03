import type { SessionSpaceRef, SpaceRole } from "@actspace/shared";

/** 一条会话能不能用 Space 的工具和提示，以及能用哪些。没有 `space` 文件头的会话什么都没有。 */
export type SpaceToolPlan = {
  readonly active: boolean;
  readonly spaceId?: string;
  readonly role?: SpaceRole;
  /** 这条会话能看到的工具名。E 加消息工具、F 加看板和订阅工具时，在 `SPACE_TOOL_NAMES` 里按角色登记。 */
  readonly tools: readonly string[];
  /** 要不要给这条会话挂 Space 的系统提示段（I 写文字，登记在 `texts.ts`）。 */
  readonly prompt: boolean;
};

/** 各角色的工具名。骨架阶段是空的：先有这张表，E、F 往里加，不用改判断的代码。 */
export const SPACE_TOOL_NAMES: Readonly<Record<SpaceRole, readonly string[]>> = Object.freeze({
  coordinator: Object.freeze(["message_agents", "add_member", "suggest_keep"]),
  worker: Object.freeze(["message_agents"]),
});

export const NO_SPACE_TOOLS: SpaceToolPlan = Object.freeze({ active: false, tools: Object.freeze([]), prompt: false });

/**
 * 判断只看文件头的 `space` 字段（不可变，创建会话时写入），不读 Journal，也不问 Space 服务：
 * 没有这个字段，Space 的工具和提示都不加，对话里也不会多出一个字。
 */
export function spaceToolPlan(space: SessionSpaceRef | undefined): SpaceToolPlan {
  if (space === undefined) return NO_SPACE_TOOLS;
  return Object.freeze({
    active: true,
    spaceId: space.spaceId,
    role: space.role,
    tools: SPACE_TOOL_NAMES[space.role],
    prompt: true,
  });
}
