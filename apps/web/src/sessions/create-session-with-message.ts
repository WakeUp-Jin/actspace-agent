import type { HostsStore } from "../connection/hosts-store";
import { randomId } from "./random-id";

export type CreateSessionResult = { ok: true; sessionId: string } | { ok: false; message: string };

/** 默认工作区和 Agent：只创建会话并提交文本，不额外切模式或模型。 */
export async function createSessionWithMessage(store: HostsStore, hostId: string, text: string): Promise<CreateSessionResult> {
  const content = text.trim();
  if (!content) return { ok: false, message: "请先输入指令" };
  const connection = store.connectionOf(hostId);
  const host = store.getState().hosts.find(item => item.hostId === hostId);
  if (!connection || !host?.description) return { ok: false, message: "已断开，正在重连…" };
  if (host.role === "hand") return { ok: false, message: "这台服务器还没配置模型" };
  if (host.maintenance) return { ok: false, message: "服务器维护中，暂时不能发送" };
  const workspace = host.description.workspaces[0];
  if (!workspace) return { ok: false, message: "服务器没有可用的工作区" };
  let step = "创建会话";
  try {
    const created = await connection.client.call("sessions.create", { workspaceId: workspace.id }) as { sessionId: string };
    step = "发送消息";
    await connection.client.call("tasks.submit", { sessionId: created.sessionId, submissionId: randomId(), content });
    return { ok: true, sessionId: created.sessionId };
  } catch (error) {
    store.reportError(hostId, error);
    return { ok: false, message: `${step}失败：${error instanceof Error ? error.message : String(error)}` };
  }
}
