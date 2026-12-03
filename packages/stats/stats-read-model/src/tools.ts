import { getService, type CordisContext } from "@actspace/cordis-adapter";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { HARNESS_STATS_QUERY_KINDS, type HarnessStatsQueryInput } from "@actspace/shared";
import { randomUUID } from "node:crypto";
import { STATS_READ_MODEL_SERVICE } from "./types.js";

export const inject = ["tools.runtime", "stats.read-model"];
export const HARNESS_STATS_TOOL = {
  description: "查询 Harness 指标。只读，与统计页使用同一份数字；按时间范围、会话类型、模式、模型和版本筛选，按 kind 选择卡片分组。结果包含后台补齐状态；sync.phase 为 syncing 时稍后重查。",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      kind: { type: "string", enum: [...HARNESS_STATS_QUERY_KINDS] },
      filter: { type: "object", additionalProperties: false, properties: {
        range: { type: "string", enum: ["day", "week", "month", "total"] },
        sessionKind: { type: "string", enum: ["main", "child", "side", "harness-engineer", "all"] },
        mode: { type: "string" }, model: { type: "string" }, revision: { type: "string" },
        agentId: { type: "string", description: "只看某个 Agent 名下的会话；填 main 表示底座（没有归属的普通会话）。" },
      }, required: ["range", "sessionKind"] },
      compare: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"], additionalProperties: false },
    }, required: ["kind", "filter"],
  },
};

/** 工具和页面只共享查询服务；工具卸载不关闭 Host 的读取模型。 */
export function apply(ctx: CordisContext): void {
  const tools = getService(ctx, TOOL_RUNTIME_SERVICE);
  const stats = getService(ctx, STATS_READ_MODEL_SERVICE);
  if (!tools || !stats) throw new Error("Harness 指标查询需要工具 Runtime 和统计读取服务。");
  const handle = tools.register({
    definition: { abiVersion: 2, pluginId: "actspace.stats-query", name: "harness_stats", definitionVersion: 1,
      ...HARNESS_STATS_TOOL, inputSchema: HARNESS_STATS_TOOL.inputSchema as never,
      effects: [], modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [], resultSchemaVersion: 1 },
    executor: { execute: async args => {
      const result = await stats.queryHarnessStats({ ...args, requestId: randomUUID() } as HarnessStatsQueryInput);
      // 会话日志只收纯 JSON：查询结果里有 undefined 字段（例如 sync.error），原样写进去整轮会失败。
      // perf-allow: 只在模型调用一次 harness_stats 时拷贝这一份查询结果，不在每步或每条日志上
      const value = JSON.parse(JSON.stringify(result));
      return { status: "completed", summary: `Harness 指标：${result.kind}`, modelOutput: [{ type: "json", value }] };
    } },
    permission: { extractResources: () => [], evaluate: () => ({ kind: "allow" }) },
  });
  ctx.effect?.(() => async () => { handle.beginDrain(); await handle.dispose(); }, "harness_stats");
}
