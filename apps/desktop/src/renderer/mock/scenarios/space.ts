import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { seedSpaceDeliverables } from "../space-deliverables-fixture";
import { requireSession, sessionProjection } from "../mock-db";
import { flowWriter } from "../space-flow-fixture";
import { MOCK_SPACE_IDS, seedSpaceDemo } from "../space-fixture";
import { spaceEvolutionHandlers } from "../space-evolution-fixture";

/**
 * Space V1 终版 demo 的数据（`?mock=space`）：三个 Space、名册（含「我的 Agent」、局部 Agent）、每种成员状态、看板、
 * 消息流水、外部事件、订阅和渠道（飞书、邮件、GitHub）、「留下」提议、订阅提议，以及几件定时推送。
 *
 * - 定时推送：页面订阅（`watchAgents` / `watchSpaceList` / `observeSpace`）之后，每隔几秒来一件事（消息、看板、状态、外部事件、
 *   新的订阅提议）；`&pushes=off` 关掉，截图用。
 * - 带交付卡片（图片、Markdown）的那几轮默认不放；`&deliverables=on` 打开（见 `space-deliverables-fixture.ts`）。
 * - 统计里「部分未知」（有请求缺定价）默认关；`&unknownCost=on` 打开。
 * - 数据时间相对打开页面的「现在」。
 * - 「Harness 自进化」页有数据（`space-evolution-fixture.ts`）：待审核、处理中、历史，并按名册里的 Agent 记好，能用顶部的 Agent 筛选。
 */
export function spaceScenario(clock: MockClock): MockHandlers {
  const search = typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search);
  const store = seedSpaceDemo(clock, { pushes: search.get("pushes") !== "off", unknownCost: search.get("unknownCost") === "on" });
  if (search.get("deliverables") === "on") seedSpaceDeliverables(clock.db, store);
  const handlers = { harnessEvolution: spaceEvolutionHandlers() as MockHandlers["harnessEvolution"] };
  const activity = search.get("activity");
  const sessionId = store.spaces.get(MOCK_SPACE_IDS.release)?.record.coordinator.sessionId;
  if (!sessionId || (activity !== "search" && activity !== "read" && activity !== "command")) return handlers;

  // 只在打开「发布验收」后启动，停在指定步骤，方便反复展开和收起。
  const run = flowWriter(clock.db, requireSession(clock.db, sessionId));
  run.user(0, "检查标题组件的测试。");
  let started = false;
  return {
    ...handlers,
    sessions: {
      getProjectionSnapshot: async (request) => {
        if (request.sessionId === sessionId && !started) {
          started = true;
          clock.schedule(() => playActivity(clock, sessionId, run.runId, activity), 300);
        }
        return sessionProjection(requireSession(clock.db, request.sessionId));
      },
    },
  };
}

function playActivity(clock: MockClock, sessionId: string, agentRunId: string, activity: "search" | "read" | "command") {
  const base = { sessionId, agentRunId, turnId: `${agentRunId}:turn`, llmCallId: `${agentRunId}:call` };
  clock.emit("agentStream", { type: "agent_run_started", sessionId, agentRunId });
  const steps = [
    { name: "grep", preview: { kind: "grep", pattern: "标题组件", displayText: "搜索 标题组件" } },
    { name: "read_file", preview: { kind: "read", filePath: "TitleBar.tsx", displayText: "读取 TitleBar.tsx" } },
    { name: "bash", preview: { kind: "bash", command: "pnpm test", commandPreview: "pnpm test", title: "运行测试", status: "running" } },
  ] as const;
  for (const { name, preview } of steps) {
    const tool = { ...base, toolCallId: `${agentRunId}:${name}`, toolName: name, preview };
    clock.emit("agentStream", { type: "tool_started", ...tool, argsPreview: JSON.stringify(preview) });
    if (name === "bash" || activity === "search" || (name === "read_file" && activity === "read")) break;
    clock.emit("agentStream", { type: "tool_finished", ...tool, resultEventId: `${tool.toolCallId}:result`, isError: false });
  }
}
