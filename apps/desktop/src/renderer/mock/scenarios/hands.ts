import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { MOCK_HAND_TOOLS, seedHand } from "../hands-fixture";
import { appendMockMessage } from "../mock-db";
import { lastRunId, seedSession } from "./seed";

/**
 * 「Agent 服务器」页和服务器标签：一台手（ubuntu-dev，14 个工具，其中一个名字太长）、一台完整 Agent（devbox）、一台离线的完整 Agent。
 * 本机会话里有一条等待审批的远端命令，审批卡带 ubuntu-dev 标签。
 */
export function handsScenario({ db }: MockClock): MockHandlers | void {
  db.hosts = [
    { id: "conn-ubuntu", hostId: "ubuntu-dev", name: "ubuntu-dev", endpoint: { kind: "wss", url: "ws://192.168.1.20:7788/host" }, state: "connected" },
    { id: "conn-devbox", hostId: "devbox", name: "开发机 devbox", endpoint: { kind: "ssh", alias: "devbox", port: 22 }, state: "connected" },
    { id: "conn-gpu", hostId: "gpu-server", name: "GPU 服务器", endpoint: { kind: "wss", url: "wss://gpu.example.com/host" }, state: "offline", error: "连接超时" },
  ];
  seedHand(db, "conn-ubuntu", { role: "hand", enabled: true, prefix: "ubuntu_dev", tools: [...MOCK_HAND_TOOLS], unavailable: { systemctl_status: "too-long" }, sandbox: true });
  seedHand(db, "conn-devbox", { role: "agent", enabled: false, prefix: "devbox", modelCount: 2, firstModel: "deepseek-chat" });
  seedHand(db, "conn-gpu", { role: "agent", enabled: false, prefix: "gpu_server", modelCount: 1 });
  const session = seedSession(db, { title: "在 ubuntu-dev 上查日志", minutesAgo: 2, turns: [["看一下 ubuntu-dev 上 nginx 的错误日志。", null]] });
  const command = "tail -n 50 /var/log/nginx/error.log";
  db.pendingApprovals.set(session.id, [{
    requestId: "mock-hand-approval-1",
    toolName: "ubuntu_dev__bash",
    summary: "查看 nginx 错误日志",
    reason: "命令在 ubuntu-dev 的沙箱里执行。",
    riskLevel: "low",
    command,
    createdAt: Date.now(),
    expiresAt: Date.now() + 24 * 60 * 60_000,
    origin: { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" },
    recovery: {
      agentRunId: lastRunId(session),
      toolCallId: "mock-hand-call-1",
      preview: { kind: "bash", status: "pending", title: "查看 nginx 错误日志", intent: "查看 nginx 错误日志", command, sandboxed: true },
    },
  }]);
  // 已结束的远端命令：成功、被拒绝、失败三种状态，都按原工具名（Bash）画，服务器只是标签。
  const history = seedSession(db, { title: "在 ubuntu-dev 上跑命令", minutesAgo: 6, turns: [["在 ubuntu-dev 上依次跑三条命令。", null]] });
  const runId = lastRunId(history);
  const origin = { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" };
  const remote = (args: { command: string; intent: string }, result: Record<string, import("@actspace/shared/runtime-v2").RuntimeJsonValue>) => {
    const message = appendMockMessage(db, history, "tool", "", runId);
    history.messages[history.messages.length - 1] = { ...message, tool: { name: "ubuntu_dev__bash", args, result: { summary: "Bash command", modelOutput: [], ...result } } };
  };
  remote({ command: "uptime", intent: "查看负载" }, { status: "completed", detail: [{ label: "output", value: "09:00:01 up 12 days, load average: 0.11, 0.08, 0.02" }, { label: "origin", value: origin }] });
  remote({ command: "rm -rf /var/cache/nginx", intent: "清理 nginx 缓存" }, { status: "failed", failure: { code: "APPROVAL_DENIED", message: "审批被拒绝" }, detail: [{ label: "origin", value: origin }] });
  remote({ command: "systemctl restart nginx", intent: "重启 nginx" }, { status: "failed", failure: { code: "REMOTE_ERROR", message: "Failed to restart nginx.service: Access denied" }, detail: [{ label: "origin", value: origin }] });
}
