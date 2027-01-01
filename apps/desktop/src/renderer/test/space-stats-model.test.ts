import { describe, expect, it } from "vitest";
import {
  agentRows, barPercents, boardHeadRight, boardMemberText, boardSegments, busyText, cacheHitText, costText, mergeBoardMembers, messageRows, modelRows,
  sinceLine, statsChangeKey, toolRows, toolsHeadRight, totalTiles,
} from "../components/space/panel/stats-model";
import { makeDetail, makeEntry, makeMember, makeModel, ready, COORD, agent } from "./space-panel-fixtures";
import { makeEmptyStats, makeStats, usage } from "./space-stats-fixtures";

const at = (year: number, month: number, day: number, hour = 12): Date => new Date(year, month - 1, day, hour);
const NOW = at(2026, 12, 6);

describe("统计的数字写法", () => {
  it("花费：和设置页同一套美元写法；有请求缺定价写「-」，不给偏小的数", () => {
    expect(costText(usage({ costUsd: 18.42 }))).toBe("$18.42");
    expect(costText(usage({ costUsd: 0.004 }))).toBe("<$0.01");
    expect(costText(usage({ costUsd: 0 }))).toBe("$0.00");
    expect(costText(usage({ costUsd: 3.2, unknownCostRequestCount: 2 }))).toBe("-");
  });

  it("缓存命中：缓存读 ÷（未缓存输入 + 缓存读 + 缓存写）；没有输入时没有这个数", () => {
    expect(cacheHitText(usage({ inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 0 }))).toBe("75%");
    expect(cacheHitText(usage({ inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }))).toBeNull();
  });

  it("干活时长：分 / 时；真实的零写 0", () => {
    expect(busyText(0)).toBe("0");
    expect(busyText(38 * 60_000)).toBe("38.0 分");
    expect(busyText(3.2 * 3_600_000)).toBe("3.2 时");
  });

  it("四个总数：Token 的副行写缓存命中；轮次的副行写失败数，没有失败就不写", () => {
    const tiles = totalTiles(makeStats().totals);
    expect(tiles.map((tile) => [tile.label, tile.value])).toEqual([["花费", "$18.42"], ["Token", "2.3M"], ["干活时长", "3.2 时"], ["轮次", "46"]]);
    expect(tiles[1]!.sub).toBe("缓存命中 75%");
    expect(tiles[2]!.sub).toBeUndefined();
    expect(tiles[3]!.sub).toBe("失败 3");
    const empty = totalTiles(makeEmptyStats().totals);
    expect(empty.map((tile) => tile.value)).toEqual(["$0.00", "0", "0", "0"]);
    expect(empty.every((tile) => tile.sub === undefined)).toBe(true);
  });
});

describe("时间行", () => {
  it("「M月D日建 · N 天」；当天建写「今天建」；归档写「建 · 归档」；往年加年份", () => {
    expect(sinceLine(at(2026, 12, 4, 8).toISOString(), undefined, NOW)).toBe("12月4日建 · 2 天");
    expect(sinceLine(at(2026, 12, 6, 8).toISOString(), undefined, NOW)).toBe("今天建");
    expect(sinceLine(at(2026, 12, 4, 8).toISOString(), at(2026, 12, 5, 8).toISOString(), NOW)).toBe("12月4日建 · 12月5日归档");
    expect(sinceLine(at(2025, 11, 20, 8).toISOString(), undefined, NOW)).toBe("2025年11月20日建 · 381 天");
    expect(sinceLine("坏的", undefined, NOW)).toBe("");
  });
});

describe("按 Agent、消息往来", () => {
  it("每个 Agent 一行，数字都写出来（0 也写）", () => {
    const rows = agentRows(makeStats().agents);
    expect(rows.map((row) => row.agent.name)).toEqual(["协调 Agent", "前端", "测试员", "已走的人"]);
    expect(rows[0]).toMatchObject({ cost: "$4.10", busy: "38.0 分", runs: "12", subagents: "0" });
    expect(rows[1]).toMatchObject({ subagents: "4" });
  });

  it("消息往来四行；副行为 0 不写；外面的来源翻成显示名", () => {
    const labels = (source: string) => ({ feishu: "飞书", schedule: "定时" } as Record<string, string>)[source];
    const rows = messageRows(makeStats().messages, labels);
    expect(rows.map((row) => `${row.from}>${row.to}:${row.count}`)).toEqual(["协调 Agent>成员:24", "成员>协调 Agent:31", "外面>协调 Agent:6", "协调 Agent>外面:4"]);
    expect(rows[1]!.sub).toBe("其中交结果 18");
    expect(rows[2]!.sub).toBe("飞书 4 · 定时 2");
    expect(rows[0]!.sub).toBeUndefined();
    expect(rows[3]!.sub).toBeUndefined();
    const zero = messageRows(makeEmptyStats().messages);
    expect(zero.map((row) => row.count)).toEqual(["0", "0", "0", "0"]);
    expect(zero.every((row) => row.sub === undefined)).toBe(true);
    // 不认识的来源原样写。
    expect(messageRows({ ...makeStats().messages, externalBySource: [{ source: "mystery", count: 3 }] })[2]!.sub).toBe("mystery 3");
  });
});

describe("看板任务", () => {
  it("图例按「完成、在做、待开始、卡住、取消」排，件数为 0 的不进", () => {
    expect(boardSegments(makeStats().board).map((item) => `${item.label} ${item.count}`)).toEqual(["完成 8", "在做 2", "卡住 1", "取消 1"]);
    expect(boardSegments(makeEmptyStats().board)).toEqual([]);
    const withAssigned = makeStats().board;
    expect(boardSegments({ ...withAssigned, byStatus: { ...withAssigned.byStatus, assigned: 3 } }).map((item) => item.label)).toEqual(["完成", "在做", "待开始", "卡住", "取消"]);
    expect(boardSegments({ ...withAssigned, byStatus: { ...withAssigned.byStatus, assigned: 3, planned: 4 } }).map((item) => `${item.label} ${item.count}`)).toContain("待派 4");
  });

  it("标题右边：N 件 · 平均 {时长}做完；还没有做完的只写 N 件；没有任务不写", () => {
    expect(boardHeadRight(makeStats().board)).toBe("12 件 · 平均 42.0 分做完");
    expect(boardHeadRight({ ...makeStats().board, averageDoneMs: undefined })).toBe("12 件");
    expect(boardHeadRight(makeEmptyStats().board)).toBe("");
  });

  it("没留名字的已移出成员合并成一行，数相加；有名字的已移出成员不动", () => {
    const merged = mergeBoardMembers([
      ...makeStats().board.members,
      { agentId: "named", name: "已走的人", removed: true, done: 2, inProgress: 0 },
    ]);
    expect(merged.map((member) => member.name)).toEqual(["前端", "测试员", "已移出的成员", "已走的人"]);
    expect(merged[2]).toMatchObject({ done: 2, inProgress: 1 });
    expect(boardMemberText(merged[0]!)).toBe("5 完成 · 1 在做");
    expect(boardMemberText(merged[1]!)).toBe("1 完成 · 0 在做");
  });
});

describe("工具、模型", () => {
  it("工具标题右边：失败、等审批为 0 时那一段不写", () => {
    expect(toolsHeadRight(makeStats().tools)).toBe("612 次 · 失败 9 · 等审批 14.0 分");
    expect(toolsHeadRight({ calls: 3, failed: 0, approvalWaitMs: 0 })).toBe("3 次");
    expect(toolsHeadRight({ calls: 3, failed: 1, approvalWaitMs: 0 })).toBe("3 次 · 失败 1");
    expect(toolsHeadRight({ calls: 0, failed: 0, approvalWaitMs: 0 })).toBe("0 次");
  });

  it("横条按最大值定满格，最多 4 个工具", () => {
    expect(barPercents([240, 180, 96, 54])).toEqual([100, 75, 40, 23]);
    expect(barPercents([0, 0])).toEqual([0, 0]);
    expect(barPercents([1000, 1])).toEqual([100, 2]);
    const rows = toolRows({ top: [...makeStats().tools.top, { name: "第五个", calls: 1 }] });
    expect(rows.map((row) => row.name)).toEqual(["bash", "read_file", "edit_file_diff", "task_list"]);
    expect(rows[0]).toMatchObject({ value: "240", percent: 100 });
  });

  it("模型行：名字用 modelLabelOf 的写法，可用列表里没有的去掉前缀原样写", () => {
    const usable = [{ key: "anthropic:claude-opus-5-5", label: "Claude Opus 5.5" }] as unknown as Parameters<typeof modelRows>[1];
    const rows = modelRows([
      { model: "anthropic:claude-opus-5-5", requestCount: 3, costUsd: 10, unknownCostRequestCount: 0 },
      { model: "openai:gpt-9", requestCount: 1, costUsd: 1, unknownCostRequestCount: 0 },
    ], usable);
    expect(rows.map((row) => row.name)).toEqual(["Claude Opus 5.5", "gpt-9"]);
  });

  it("模型行：花费按美元写；有请求缺定价写「-」", () => {
    const rows = modelRows([
      { model: "A", requestCount: 3, costUsd: 10, unknownCostRequestCount: 0 },
      { model: "B", requestCount: 3, costUsd: 5, unknownCostRequestCount: 1 },
    ]);
    expect(rows.map((row) => [row.name, row.value, row.percent])).toEqual([["A", "$10.00", 100], ["B", "-", 50]]);
  });
});

describe("什么时候重读", () => {
  it("指纹只随最新消息、看板版本、成员状态变", () => {
    const base = makeModel({ detail: makeDetail([makeMember("fe", { status: "idle" })]), messages: ready([makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] })]) });
    const key = statsChangeKey(base);
    expect(statsChangeKey({ ...base })).toBe(key);
    expect(statsChangeKey({ ...base, messages: ready([...(base.messages.status === "ready" ? base.messages.value : []), makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] })]) })).not.toBe(key);
    expect(statsChangeKey({ ...base, detail: makeDetail([makeMember("fe", { status: "working" })]) })).not.toBe(key);
    expect(statsChangeKey({ ...base, board: ready({ spaceId: "spc_test", version: 9, tasks: [], notices: [] }) })).not.toBe(key);
  });
});
