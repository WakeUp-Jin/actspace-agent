import type {
  BoardNoticeDigest,
  ContextTextGetter,
  ContextTextVariables,
  ContextTextRegistration,
  SpaceSessionContext,
} from "@actspace/shared";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";

/** Drafts for batch I. */
export const DRAFTS = {
  coordinator:
    "你是这个 Space 的负责人。理解目标、拆分任务并交给合适的成员（用 assign_task 派活，它会在看板上记一条任务并通知对方），跟进结果，向用户汇报。看板上的任务状态由成员自己改，可能和实际情况对不上，看到不对就用 board_update 改。没有合适成员时可以加入或新建成员。",
  worker:
    "你是 Space 的成员。按工作指引完成任务，可以用 message_agents 联系其他成员或协调 Agent。收到任务编号（T1、T2……）时：开始做就用 board_update 把它改成进行中，做完改成做完并写一句结果，做不下去改成卡住并写原因。发现额外的活不要自己加任务，发消息告诉协调 Agent。",
  message_agents:
    "给当前 Space 的一个或几个成员发消息。to 使用成员 id、唯一名字，或 coordinator（协调 Agent）。送达即返回，不等待回复。",
  add_member:
    "仅协调 Agent 可用。从名册加入全局 Agent，或给出 name、description、guidance 新建局部 Agent。两种方式选一种。",
  suggest_keep: "仅协调 Agent 可用。向用户提议留下一个局部 Agent；同一个 Agent 只问一次。",
  board_read:
    "读当前 Space 的共享看板：任务（编号、标题、要求、负责人、状态、最近进展）和通知。section 选 tasks、notices 或 all；可按 assignee（成员 id 或名字）、status 过滤任务；includeWithdrawn 为真时通知里也包含已撤回的。对话里只带最新 20 条有效通知，更早的用它读。",
  board_update:
    "改看板。op 选一种：update_task（改任务：taskId，加 status 和/或 note；协调 Agent 还可以改 title、detail、assignee）、post_notice（发通知：text，让大家知道一件事）、withdraw_notice（撤回通知：noticeId）。Worker 只能改派给自己的任务的 status 和 note，只能撤回自己发的通知；看板的变化不会叫醒任何人。",
  assign_task:
    "仅协调 Agent 可用。派活：to 是成员 id 或名字，title 是一句话标题，detail 写具体要求。一次调用在看板记一条任务（状态：已派），并给对方发一条带任务编号的消息；消息没送到时任务会被取消并返回错误。",
  reply_external:
    "仅协调 Agent 可用。回复订阅进来的外部事件：eventId 是事件编号，text 是要说的话。只有订阅里打开了「允许回复」、且这种来源能回复才行；返回发送状态（sent、pending、failed）。",
  propose_subscription:
    "仅协调 Agent 可用。向用户提议加一条订阅：source 是来源种类，filter 是过滤条件，reason 写为什么需要；可给 name 和 replyAllowed。用户在界面上同意并补全凭据后才会生效，这里只提交提议。",
  context: "Space: {{name}}\n说明：{{instructions}}\n成员：\n{{members}}{{workspace}}",
  /** Only a Worker in its own git worktree sees this line (the second and later Workers of a git-repo Space). */
  worktree:
    "\n工作目录：你在独立的 git 工作树 {{path}} 里工作，分支 {{branch}}（基于 {{baseBranch}}）。同一个 Space 的其他成员各有自己的工作树，互不干扰；改动要靠 git 合并回去。",
  /** The message a Worker receives for an assigned task (the Space service wraps it as an agent message). */
  taskAssigned:
    "任务 {{id}}：{{title}}\n\n{{detail}}\n\n开始做时用 board_update 把 {{id}} 改成进行中；做完改成做完并写一句结果；做不下去改成卡住并写原因。",
  /** Supplement: the notices that are in force now. Replayed whole whenever the set changes. */
  boardNotices: "看板上当前有效的通知（最新 {{count}} 条，更早的用 board_read 查看）：\n{{lines}}",
  boardNoticesEmpty: "看板上现在没有有效的通知。",
} as const;
type DraftName = keyof typeof DRAFTS;

const IDS: Readonly<Record<DraftName, string>> = Object.freeze({
  coordinator: "system/space/coordinator",
  worker: "system/space/worker",
  message_agents: "tool/message_agents/description",
  add_member: "tool/add_member/description",
  suggest_keep: "tool/suggest_keep/description",
  board_read: "tool/board_read/description",
  board_update: "tool/board_update/description",
  assign_task: "tool/assign_task/description",
  reply_external: "tool/reply_external/description",
  propose_subscription: "tool/propose_subscription/description",
  context: "message/space/context",
  worktree: "message/space/worktree",
  taskAssigned: "message/space/task-assigned",
  boardNotices: "message/space/board-notices",
  boardNoticesEmpty: "message/space/board-notices-empty",
});
const VARIABLES: Readonly<Partial<Record<DraftName, readonly string[]>>> = Object.freeze({
  context: ["name", "instructions", "members", "workspace"],
  worktree: ["path", "branch", "baseBranch"],
  taskAssigned: ["id", "title", "detail"],
  boardNotices: ["count", "lines"],
});
/** Messages and supplements are not part of the resident system text. */
const NOT_RESIDENT: ReadonlySet<DraftName> = new Set([
  "context",
  "worktree",
  "taskAssigned",
  "boardNotices",
  "boardNoticesEmpty",
]);

export function textId(name: DraftName): string {
  return IDS[name];
}
export const TEXTS = (Object.keys(DRAFTS) as DraftName[]).map((name) => ({
  id: textId(name),
  text: DRAFTS[name],
  variables: VARIABLES[name] ?? [],
  resident: !NOT_RESIDENT.has(name),
  owner: { kind: "builtin" as const, pluginId: TOOL_SPACE_PLUGIN_ID },
})) satisfies readonly ContextTextRegistration[];
export function resolveText(
  name: DraftName,
  variables: ContextTextVariables = {},
  getText?: ContextTextGetter,
): string {
  if (getText) return getText(textId(name), variables);
  return DRAFTS[name].replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    Object.hasOwn(variables, key) ? String(variables[key]) : "",
  );
}
export function renderSpaceContext(info: SpaceSessionContext, getText?: ContextTextGetter): string {
  return resolveText(
    "context",
    {
      name: info.spaceName,
      instructions: info.instructions,
      members: info.members
        .map((m) => `- ${m.agentId}: ${m.name} · ${m.description}${m.local ? " · 局部" : ""}`)
        .join("\n"),
      workspace: info.worktree
        ? resolveText(
            "worktree",
            { path: info.worktree.path, branch: info.worktree.branch, baseBranch: info.worktree.baseBranch },
            getText,
          )
        : "",
    },
    getText,
  );
}
/**
 * The notices in force, for the supplement. Once a Space has ever had a notice, an empty set renders the closing text
 * instead of nothing, so the model is told they are gone. A Space that never had one renders nothing (undefined).
 */
export function renderBoardNotices(
  digest: BoardNoticeDigest,
  info: Pick<SpaceSessionContext, "members">,
  getText?: ContextTextGetter,
): string | undefined {
  if (digest.version === 0) return undefined;
  if (digest.notices.length === 0) return resolveText("boardNoticesEmpty", {}, getText);
  const names = new Map(info.members.map((member) => [member.agentId, member.name]));
  const lines = digest.notices.map((notice) => {
    const author =
      notice.author.kind === "coordinator" ? "协调 Agent" : (names.get(notice.author.agentId) ?? notice.author.agentId);
    return `- ${notice.id} · ${author} · ${notice.createdAt}：${notice.text}`;
  });
  return resolveText("boardNotices", { count: digest.notices.length, lines: lines.join("\n") }, getText);
}
