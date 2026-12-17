import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { mockEvaluationOptionsFromSearch } from "../harness-evaluation-fixture";
import { mockHarnessEvolutionV3 } from "../harness-evolution-fixture";

/**
 * 「Harness 自进化」页的 V3 示例（直接打开该页，起始位置见 `components/harness-stats/dev-start.ts`）：
 * 待审核里有上下文、工具插件和两者兼有的修改，带回放结果、没回放、回放被跳过的各一条；运行卡片带常驻用量和提醒。
 * `&reminders=none|one|three` 选提醒条数，`&resident=normal|negative|hot` 选常驻用量（负数是净减少），`&theme=dark` 切深色；
 * 加 `&view=settings` 打开 设置 › 自进化，评估环境的参数（`&docker=`、`&base=`、`&connected=`、`&component=`）见 `harness-evaluation-fixture.ts`。
 */
export function harnessEvolutionScenario(_clock: MockClock): MockHandlers | void {
  const search = typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search);
  const reminders = search.get("reminders");
  const resident = search.get("resident");
  const flat = mockHarnessEvolutionV3({
    ...(reminders === "none" || reminders === "one" || reminders === "three" ? { reminders } : {}),
    ...(resident === "normal" || resident === "negative" || resident === "hot" ? { resident } : {}),
    evaluation: mockEvaluationOptionsFromSearch(search),
  });
  const entries = Object.entries(flat).map(([key, handler]) => [key.replace(/^harnessEvolution\./, ""), handler] as const);
  return { harnessEvolution: Object.fromEntries(entries) as MockHandlers["harnessEvolution"] };
}
