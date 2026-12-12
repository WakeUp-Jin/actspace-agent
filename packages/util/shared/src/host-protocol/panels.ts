import type { ManagedContextProjection } from "../context-projection";
import type { BackgroundBashTaskView } from "../runtime-v2/tasks";
import type { SubagentTree } from "../runtime-v2/subagent-projection";

/** 远程会话补上的三个右侧面板（设计第 10 节）。 */
export const SESSION_PANELS = ["subagents", "background-tasks", "context"] as const;
export type SessionPanelName = typeof SESSION_PANELS[number];

/** `sessions.panel` 的参数。变化通知复用已有的 `session-changed`，收到后重新读；停止后台任务走 `tasks.stopBackground`。 */
export type SessionPanelParams = { readonly sessionId: string; readonly panel: SessionPanelName };

/** 子 Agent 面板：由主会话自己的 Journal 折叠出来的子 Agent 树（`foldSubagentTree`）；各子 Agent 的过程用它的会话 id 走 `sessions.observe`。 */
export type SessionSubagentsPanel = {
  readonly panel: "subagents";
  readonly sessionId: string;
  readonly tree: SubagentTree;
  readonly runningCount: number;
  /** 按子会话 ID 补充模型、累计用量及运行中的动态。无法取得的字段省略。 */
  readonly childFacts?: Readonly<Record<string, SessionChildFacts>>;
};
export type SessionChildFacts = { readonly model?: string; readonly totalTokens?: number; readonly activity?: string };

/** Validate the optional map when present. Only short display facts belong here, never event payloads. */
export function isSessionChildFacts(value: unknown): value is NonNullable<SessionSubagentsPanel["childFacts"]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([id, facts]) => {
    if (!id.trim() || !facts || typeof facts !== "object" || Array.isArray(facts)) return false;
    return Object.entries(facts).every(([key, field]) => {
      if (key === "totalTokens") return typeof field === "number" && Number.isSafeInteger(field) && field >= 0;
      return (key === "model" || key === "activity") && typeof field === "string" && !!field.trim();
    });
  });
}
/** 后台任务面板：后台命令的列表（后台 Agent 在子 Agent 面板里）。输出用 `tasks.readBackgroundOutput` 读取。 */
export type SessionBackgroundTasksPanel = { readonly panel: "background-tasks"; readonly sessionId: string; readonly tasks: readonly BackgroundBashTaskView[] };
/** 上下文面板：Context Engine 发布的只读投影；没有（会话还没跑过）时是 null。 */
export type SessionContextPanel = { readonly panel: "context"; readonly sessionId: string; readonly projection: ManagedContextProjection | null };
export type SessionPanelResult = SessionSubagentsPanel | SessionBackgroundTasksPanel | SessionContextPanel;
