import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EvolutionEditSummary, EvolutionHistoryEntry } from "@actspace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessEvolutionPage } from "../components/harness-evolution/HarnessEvolutionPage";
import { buildFilterChips } from "../components/harness-evolution/EvolutionAgentFilter";
import { mockHarnessEvolution } from "../mock/harness-evolution-fixture";
import { setupBridge } from "./helpers/bridge";

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const EDITS: readonly EvolutionEditSummary[] = [
  { id: "base-1", title: "底座：压缩前先提醒", reason: "压缩总是突然发生。", status: "pending-review" },
  { id: "fe-1", title: "前端：组件文件名统一小写", reason: "仓库里混用。", status: "pending-review", agentId: "agt_fe", agentName: "前端 Agent" },
  { id: "grow-1", title: "测试补全：从这条会话长出一个 Agent", reason: "你反复让它补测试。", status: "pending-review", createsAgent: true },
];
const HISTORY: readonly EvolutionHistoryEntry[] = [
  { ref: "a".repeat(40), id: "h-fe", title: "前端：已批准的旧修改", at: new Date().toISOString(), result: "applied", source: { kind: "harness-engineer" }, agentId: "agt_fe" },
];

function install() {
  const base = mockHarnessEvolution({ edits: EDITS, history: HISTORY });
  const decide = vi.fn(base["harnessEvolution.decide"]);
  setupBridge({ ...base, "harnessEvolution.decide": decide }, "space");
  return { decide };
}

const chip = (name: RegExp) => screen.getByRole("radio", { name });

describe("Harness 自进化 · 哪个 Agent", () => {
  it("筛选排在列表上方：全部、底座、其余全局 Agent；待审核数写在角标上", async () => {
    install();
    render(<HarnessEvolutionPage />);
    const group = await screen.findByRole("radiogroup", { name: "哪个 Agent" });
    expect(within(group).getByRole("radio", { name: /全部/ })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: /底座/ })).toBeInTheDocument();
    expect(await within(group).findByRole("radio", { name: /前端 Agent/ })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "等你决定" })).getByText("3")).toBeInTheDocument();
    expect(screen.queryByText(/每条修改只改一个 Agent/)).toBeNull();
  });

  it("选一个 Agent 后只列它的修改，头部数字也跟着变", async () => {
    install();
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("radio", { name: /前端 Agent/ }));
    const list = await screen.findByRole("list", { name: "待审核的修改" });
    await advance(0);
    expect(within(list).getByText("前端：组件文件名统一小写")).toBeInTheDocument();
    expect(within(list).queryByText("底座：压缩前先提醒")).toBeNull();
    expect(within(screen.getByRole("region", { name: "等你决定" })).getByText("1")).toBeInTheDocument();
  });

  it("筛到没有待审核的 Agent：写「这个 Agent 没有等你决定的修改。」", async () => {
    install();
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("radio", { name: /测试 Agent/ }));
    expect(await screen.findByText("这个 Agent 没有等你决定的修改。")).toBeInTheDocument();
  });

  it("每条待审核写「改的是谁」：底座写「底座」，会长出新 Agent 的写「新的 Agent」", async () => {
    install();
    render(<HarnessEvolutionPage />);
    const list = await screen.findByRole("list", { name: "待审核的修改" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("改的是底座");
    expect(rows[1]).toHaveTextContent("改的是前端 Agent");
    expect(rows[2]).toHaveTextContent("新的 Agent");
  });

  it("会长出新 Agent 的修改：按钮是「批准并起名」，起名后把名字交给 decide，名字空时不能批准", async () => {
    const { decide } = install();
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("button", { name: /批准并起名/ }));
    const detail = await screen.findByRole("main", { name: "修改详情" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const nameInput = within(detail).getByLabelText(/名字/);
    await u.clear(nameInput);
    expect(within(detail).getByRole("button", { name: "批准" })).toBeDisabled();
    await u.type(nameInput, "测试补全");
    await u.click(within(detail).getByRole("button", { name: "批准" }));
    await advance(6000);
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ id: "grow-1", decision: "approve", agentName: "测试补全" }));
  });

  it("普通修改批准不带名字", async () => {
    const { decide } = install();
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("button", { name: "批准 底座：压缩前先提醒" }));
    await advance(6000);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide.mock.calls[0]![0]).not.toHaveProperty("agentName");
  });

  it("历史按 Agent 筛，筛空时写「这个 Agent 还没有历史修改。」", async () => {
    install();
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("radio", { name: /测试 Agent/ }));
    await u.click(screen.getByRole("button", { name: "历史" }));
    expect(await screen.findByText("这个 Agent 还没有历史修改。")).toBeInTheDocument();
  });

  it("从名册进来时带着初始 Agent", async () => {
    install();
    render(<HarnessEvolutionPage initialAgentId="agt_fe" />);
    await screen.findByRole("list", { name: "待审核的修改" });
    expect(chip(/前端 Agent/)).toHaveAttribute("aria-checked", "true");
  });
});

describe("buildFilterChips", () => {
  const record = (id: string, name: string, scope: "global" | { space: string }, origin: "user" | "migrated" = "user") => ({
    schemaVersion: 1 as const, id, name, description: "", avatar: 1, model: null, scope, origin, createdAt: "2026-12-01T00:00:00.000Z",
  });

  it("局部 Agent 只有在有待审核或历史修改时才列出，并带上「只在这个 Space」的小注", () => {
    const agents = [record("g1", "全局甲", "global"), record("my", "我的 Agent", "global", "migrated"), record("l1", "局部乙", { space: "s" }), record("l2", "局部丙", { space: "s" })];
    const chips = buildFilterChips(agents, 2, new Map([["l1", 2]]), new Set(["l1"]));
    expect(chips.map((item) => item.label)).toEqual(["全部", "底座", "我的 Agent", "全局甲", "局部乙"]);
    expect(chips.at(-1)?.note).toBe("只在这个 Space");
    expect(chips.at(-1)?.count).toBe(2);
  });
});
