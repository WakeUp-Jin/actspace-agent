import type { ContextTextGetter, ContextTextRegistration, SpaceResultNotice } from "@actspace/shared";
import { SPACE_PLUGIN_ID } from "./manifest.js";

/** Drafts; batch I owns the final wording. */
export const TEXTS = [
  {
    id: "message/space/result",
    text: "成员 {{name}} 的本轮结局：{{outcome}}。\n{{reply}}\n未完成任务：{{tasks}}{{details}}",
    variables: ["name", "outcome", "reply", "tasks", "details"],
    resident: false,
    owner: { kind: "builtin", pluginId: SPACE_PLUGIN_ID },
  },
] as const satisfies readonly ContextTextRegistration[];
export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
export function agentMessage(name: string, role: string, text: string): string {
  return `<agent_message from="${escapeXml(name)}" role="${role}">\n${escapeXml(text)}\n</agent_message>`;
}
export function resultText(notice: SpaceResultNotice, getText?: ContextTextGetter): string {
  const values: Record<string, string> = {
    name: notice.agentName,
    outcome: notice.outcome,
    reply: notice.lastReply,
    tasks: notice.openTasks.map((t) => `${t.id}: ${t.title}`).join("; ") || "无",
    details: `${notice.failure ? `\n失败原因：${notice.failure}` : ""}${notice.truncated ? `\n回复已截断，完整记录：${notice.transcriptPath ?? notice.sessionId}` : ""}`,
  };
  if (getText) return getText(TEXTS[0].id, values);
  return TEXTS[0].text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? "");
}

/** Why a Space work record refuses user writes; drafts, batch I owns the final wording. */
export const ADMISSION_TEXTS = {
  archived: "Space「{{name}}」已归档，工作记录只读。恢复这个 Space 后才能继续发消息。",
  gone: "这条会话所属的 Space 已删除或不存在，工作记录只读。",
  notMember: "这条会话已不是 Space「{{name}}」的{{role}}会话（成员已被移除，或这个 Agent 已被删除），工作记录只读。",
} as const;
export function admissionText(key: keyof typeof ADMISSION_TEXTS, variables: Record<string, string> = {}): string {
  return ADMISSION_TEXTS[key].replace(/\{\{(\w+)\}\}/g, (_, name: string) => variables[name] ?? "");
}
