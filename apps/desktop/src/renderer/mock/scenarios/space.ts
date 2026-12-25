import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { seedSpaceDeliverables } from "../space-deliverables-fixture";
import { seedSpaceDemo } from "../space-fixture";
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
  return { harnessEvolution: spaceEvolutionHandlers() as MockHandlers["harnessEvolution"] };
}
