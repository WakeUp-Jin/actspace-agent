import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";

type EventRecord = Readonly<Record<string, RuntimeJsonValue>>;

/**
 * Space 工具（`packages/space/tool-space`）在对话里的一行：动词 + 关键对象，不带原始参数和模型读的结果。
 * 这些工具的参数里有很长的 `detail` / `text`，结果是给模型看的 JSON，都不进这一行。
 */
export const SPACE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "message_agents", "add_member", "suggest_keep", "board_read", "board_update", "board_plan",
  "assign_task", "reply_external", "propose_subscription", "send_file", "session_history", "report_to_user",
]);

/** 看板任务状态的叫法，和 Space 面板一致。 */
const TASK_STATUS_LABEL: Readonly<Record<string, string>> = { planned: "待派", assigned: "已派", "in-progress": "进行中", done: "做完", blocked: "卡住", cancelled: "取消" };

const MAX_PARTS = 3;
const MAX_TITLE_CHARS = 60;

/** `result` 是结果详情：`assign_task` 的任务编号、标题、负责人名字，`board_plan` 的条数。还在执行或老会话没有。 */
export function spaceToolTitle(toolName: string, args: EventRecord, result: EventRecord, describe: ((agentId: string) => string | undefined) | undefined): string | undefined {
  const who = (value: RuntimeJsonValue | undefined) => { const id = text(value); return id === undefined ? undefined : describe?.(id) ?? id; };
  switch (toolName) {
    case "message_agents": {
      const names = Array.isArray(args.to) ? args.to.flatMap((value) => who(value) ?? []) : [];
      if (!names.length) return "发消息";
      return `发消息给 ${names.slice(0, MAX_PARTS).join("、")}${names.length > MAX_PARTS ? ` 等 ${names.length} 位` : ""}`;
    }
    case "assign_task": {
      const taskId = text(result.taskId);
      const assignee = text(result.assignee) ?? who(args.to);
      // 派看板上已有的任务时参数里没有标题，从结果里读。
      const title = short(text(args.title) ?? text(result.title));
      return `${taskId ? `派活 ${taskId}${assignee ? " 给 " : ""}` : `派活${assignee ? "给 " : ""}`}${assignee ?? ""}${title ? `：${title}` : ""}`;
    }
    case "add_member": {
      const agent = who(args.agentId);
      if (agent) return `拉入成员 ${agent}`;
      const name = text(args.name);
      return name ? `新建成员 ${name}` : "添加成员";
    }
    case "suggest_keep": {
      const agent = who(args.agentId);
      return agent ? `建议留下 ${agent}` : "建议留下成员";
    }
    case "board_plan": {
      const count = typeof result.count === "number" ? result.count : undefined;
      const parent = text(result.parent) ?? text(args.parent);
      return `${parent ? `在 ${parent} 下` : ""}计划${count === undefined ? "任务" : ` ${count} 条任务`}`;
    }
    case "board_read": {
      const taskId = text(args.taskId);
      if (taskId) return `读任务 ${taskId}`;
      const under = text(args.under);
      if (under) return `读看板 ${under} 下的任务`;
      const section = text(args.section);
      return section === "tasks" ? "读看板任务" : section === "notices" ? "读看板通知" : "读看板";
    }
    case "board_update": {
      const taskId = text(args.taskId);
      const op = text(args.op);
      if (op === "post_notice") return "发看板通知";
      if (op === "withdraw_notice") return `撤回通知${text(args.noticeId) ? ` ${text(args.noticeId)}` : ""}`;
      const status = TASK_STATUS_LABEL[text(args.status) ?? ""];
      if (!status && typeof args.parent === "string") return `挪动任务${taskId ? ` ${taskId}` : ""}`;
      return `更新任务${taskId ? ` ${taskId}` : ""}${status ? ` → ${status}` : ""}`;
    }
    case "reply_external": return "回复外部消息";
    case "propose_subscription": {
      const source = short(text(args.name) ?? text(args.source));
      return source ? `提议订阅 ${source}` : "提议订阅";
    }
    case "session_history": return "查历史会话";
    case "report_to_user": return "向用户汇报";
    default: return undefined;
  }
}

function text(value: RuntimeJsonValue | undefined): string | undefined { return typeof value === "string" && value.length > 0 ? value : undefined; }
function short(value: string | undefined): string | undefined {
  const line = value?.split(/\r?\n/).find((part) => part.trim())?.trim();
  return line && line.length > MAX_TITLE_CHARS ? `${line.slice(0, MAX_TITLE_CHARS - 1)}…` : line;
}
