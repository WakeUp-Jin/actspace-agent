import type { SubagentListItem } from "@actspace/shared";
import type { BackgroundBashTaskView } from "@actspace/shared/runtime-v2";
import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { seedSession } from "./seed";

/**
 * 远端 Host：一台已连接、一台离线、一台已撤销，供运行位置菜单和侧栏做视觉验证。
 * devbox 的会话带子 Agent 与后台任务数据，用来看远端会话的右侧三个面板（上下文用默认的假数据）。
 */
export function remoteHostScenario({ db }: MockClock): MockHandlers | void {
  db.hosts = [
    { id: "conn-devbox", hostId: "devbox", name: "开发机 devbox", endpoint: { kind: "ssh", alias: "devbox", port: 22 }, state: "connected" },
    { id: "conn-gpu", hostId: "gpu-server", name: "GPU 服务器", endpoint: { kind: "wss", url: "wss://gpu.example.com/host" }, state: "offline", error: "连接超时" },
    { id: "conn-laptop", hostId: "old-laptop", name: "旧笔记本", endpoint: { kind: "ssh", alias: "old-laptop", port: 22 }, state: "revoked", error: "配对已被撤销" },
  ];
  seedSession(db, { title: "本地：整理设置页", minutesAgo: 30, turns: [["设置页的分组顺序是什么？", "通用、模型、工具、媒体、技能、扩展、活动。"]] });
  const devbox = seedSession(db, { title: "devbox：跑集成测试", minutesAgo: 5, hostId: "devbox", turns: [["在 devbox 上跑一遍集成测试。", "已在 devbox 上完成：42 个通过，0 个失败。"]] });
  seedSession(db, { title: "GPU：训练日志", minutesAgo: 120, hostId: "gpu-server", turns: [["看一下昨晚的训练日志。", "第 12 个 epoch 后 loss 稳定在 0.31。"]] });
  const now = Date.now();
  const agents: SubagentListItem[] = [
    { agentId: "devbox-explore", ordinal: 1, kind: "local", preset: "explore", description: "查找集成测试的入口", status: "running", activationCount: 1, background: false, createdAt: new Date(now - 40_000).toISOString(), activeSince: new Date(now - 40_000).toISOString(), transcriptPath: "/home/dev/.actspace/sessions/devbox-explore/transcript.md" },
    { agentId: "devbox-agent", ordinal: 2, kind: "local", preset: "general", description: "整理失败用例的原因", status: "ended", activationCount: 1, background: false, createdAt: new Date(now - 300_000).toISOString(), activeSince: new Date(now - 300_000).toISOString(), endedAt: new Date(now - 240_000).toISOString(), transcriptPath: "/home/dev/.actspace/sessions/devbox-agent/transcript.md", result: "没有失败用例，42 个全部通过。" },
  ];
  const tasks: BackgroundBashTaskView[] = [
    { taskId: "devbox-watch", callId: "devbox-call-watch", description: "监听构建", command: "pnpm build --watch", cwd: "/home/dev/api", sandboxed: true, status: "running", startedAt: now - 75_000 },
    { taskId: "devbox-test", callId: "devbox-call-test", description: "运行集成测试", command: "pnpm test:integration", cwd: "/home/dev/api", sandboxed: true, status: "completed", startedAt: now - 200_000, endedAt: now - 140_000, exitCode: 0 },
  ];
  return {
    sessions: { getSubagents: async ({ sessionId }) => (sessionId === devbox.id ? agents : []) },
    tasks: { listBackground: async ({ sessionId }) => (sessionId === devbox.id ? tasks : []) },
  };
}
