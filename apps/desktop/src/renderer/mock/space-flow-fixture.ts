import type { SpaceMessageIndexEntry, SpaceParty } from "@actspace/shared";
import type { MockDb, MockMessage, MockSession, MockToolCall } from "./mock-db";

/**
 * 「结算页改版」里给消息流收敛用的对话内容（front-space-消息流收敛.md）：协调 Agent 和前端 Agent 的过程、
 * 汇报和发消息、派活、回复外部这几种调用。时间写「几分钟前」，和消息流水对得上，才能按时间穿插。
 */

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

export type FlowWriter = ReturnType<typeof flowWriter>;

/** 往一条会话里按时间追加内容；同一个 writer 写出来的是同一轮。调用顺序要按时间从早到晚。 */
export function flowWriter(db: MockDb, session: MockSession) {
  const runId = db.nextId("space-run");
  const push = (role: MockMessage["role"], minutesAgo: number, content: string, tool?: MockToolCall) => {
    const message: MockMessage = { id: db.nextId(role), role, content, createdAt: ago(minutesAgo), agentRunId: runId, ...(tool ? { tool } : {}) };
    session.messages.push(message);
  };
  const tool = (minutesAgo: number, name: string, args: MockToolCall["args"], result?: Record<string, string>) =>
    push("tool", minutesAgo, "", { name, args, result: { status: "completed", summary: name, ...(result ? { detail: [{ label: "result", value: result }] } : {}) } });
  return {
    runId,
    user: (minutesAgo: number, text: string) => push("user", minutesAgo, text),
    say: (minutesAgo: number, text: string) => push("assistant", minutesAgo, text),
    read: (minutesAgo: number, path: string) => tool(minutesAgo, "read_file", { path }),
    edit: (minutesAgo: number, path: string) => tool(minutesAgo, "edit_file", { path, oldString: "PaymentPicker", newString: "PayMethod" }),
    bash: (minutesAgo: number, command: string) => tool(minutesAgo, "bash", { command }),
    report: (minutesAgo: number, text: string) => tool(minutesAgo, "report_to_user", { text }),
    /** `withId: false` 模拟旧会话和延后加载的详情：没有消息编号，按正文、收件人和时间对应到流水。 */
    send: (minutesAgo: number, entry: SpaceMessageIndexEntry, text: string, withId = true) =>
      tool(minutesAgo, "message_agents", { to: entry.to.flatMap(memberId), text }, withId ? { messageId: entry.id } : undefined),
    assign: (minutesAgo: number, taskId: string, to: string, title: string) => tool(minutesAgo, "assign_task", { to, title }, { taskId, assignee: to }),
    add: (minutesAgo: number, agentId: string) => tool(minutesAgo, "add_member", { agentId }),
    reply: (minutesAgo: number, eventId: string, text: string) => tool(minutesAgo, "reply_external", { eventId, text }),
  };
}

const memberId = (party: SpaceParty): string[] => (party.kind === "coordinator" ? ["coordinator"] : party.kind === "agent" ? [party.agentId] : []);
