import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessEvolutionPage } from "../components/harness-evolution/HarnessEvolutionPage";
import { setupBridge } from "./helpers/bridge";

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** `?mock=space` 下的自进化页：不加任何覆盖，只靠场景自带的数据（以前整页「读取失败」，因为 mock 没实现 overview / listEdits）。 */
describe("?mock=space 的 Harness 自进化页", () => {
  it("能读到概况和待审核列表，没有「读取失败」", async () => {
    setupBridge({}, "space");
    render(<HarnessEvolutionPage />);
    const list = await screen.findByRole("list", { name: "待审核的修改" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(within(screen.getByRole("region", { name: "等你决定" })).getByText("4")).toBeInTheDocument();
    expect(screen.queryByText(/读取失败|does not implement/)).toBeNull();
  });

  it("顶部能按 Agent 筛选，列表和数字跟着变（前端 Agent 1 条、底座 2 条）", async () => {
    setupBridge({}, "space");
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("radio", { name: /前端 Agent/ }));
    let list = await screen.findByRole("list", { name: "待审核的修改" });
    await advance(0);
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("读文件找不到路径时，提示相近的文件名")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "等你决定" })).getByText("1")).toBeInTheDocument();
    await u.click(screen.getByRole("radio", { name: /底座/ }));
    await advance(0);
    list = await screen.findByRole("list", { name: "待审核的修改" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "等你决定" })).getByText("2")).toBeInTheDocument();
  });

  it("历史页能看到记录，并按 Agent 筛选", async () => {
    setupBridge({}, "space");
    const u = user();
    render(<HarnessEvolutionPage />);
    await u.click(await screen.findByRole("button", { name: "历史" }));
    expect(await screen.findByText("新增工具 date_diff")).toBeInTheDocument();
    expect(screen.getByText("大文件默认只读前 400 行")).toBeInTheDocument();
    await u.click(await screen.findByRole("radio", { name: /前端 Agent/ }));
    await advance(0);
    expect(await screen.findByText("大文件默认只读前 400 行")).toBeInTheDocument();
    expect(screen.queryByText("新增工具 date_diff")).toBeNull();
  });
});
