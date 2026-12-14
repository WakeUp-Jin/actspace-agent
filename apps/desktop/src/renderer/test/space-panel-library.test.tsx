import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceLiveEvent, SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { clearSpaceToast } from "../components/space/toast/space-toast";
import { LibraryPanel } from "../components/space/panel/LibraryPanel";
import { COORD, NOW, SPACE_ID, agent, iso, makeDetail, makeEntry, makeMember, makeModel, ready } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  actions: { retry: vi.fn(), reloadLibrary: vi.fn() },
  reveal: vi.fn(async (_spaceId: string, _path: string) => {}),
  toasts: [] as string[],
  live: null as null | ((event: SpaceLiveEvent) => void),
}));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
  useSpaceLive: (_spaceId: string, listener: (event: SpaceLiveEvent) => void) => { h.live = listener; },
}));
vi.mock("../api/spaces", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/spaces")>()), revealSpaceLibraryFile: h.reveal }));
vi.mock("../components/space/toast/space-toast", () => ({ notifySpace: (text: string) => { h.toasts.push(text); }, clearSpaceToast: () => {} }));

const delivered = (name: string, minutesAgo: number, by: { name: string; removed?: boolean }, exists = true) => ({
  path: `/work/${name}`,
  name,
  deliveredAt: iso(minutesAgo),
  deliveredBy: { role: "member" as const, agentId: "fe", name: by.name, removed: by.removed ?? false },
  sessionId: "ses_fe",
  exists,
});
const library = [
  delivered("登录页.md", 30, { name: "前端" }),
  delivered("report.md", 20, { name: "后端", removed: true }, false),
  delivered("需求.md", 10, { name: "前端" }),
];

beforeEach(() => {
  // 「今天 / 昨天」按当前日期算，固定到夹具的 NOW，测试不随跑的日子变。只假 Date，userEvent 的计时照常。
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.model = makeModel({ detail: makeDetail([makeMember("fe", { name: "前端" })]), library: ready(library) });
  h.actions.reloadLibrary.mockClear();
  h.actions.retry.mockClear();
  h.reveal.mockClear();
  h.toasts.length = 0;
  h.live = null;
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  clearSpaceToast();
});

const hhmm = (minutesAgo: number): string => {
  const date = new Date(NOW - minutesAgo * 60_000);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

describe("LibraryPanel", () => {
  it("进入时重读一次；顶部文件数，一行一个文件，行尾写谁交的和时间，已删的文件划线", () => {
    render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(h.actions.reloadLibrary).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3 个文件")).toBeInTheDocument();
    expect(screen.getByText(`前端 · ${hhmm(30)}`)).toBeInTheDocument();
    expect(screen.getByText(`后端 · ${hhmm(20)}`)).toBeInTheDocument();
    expect(screen.getByText(`前端 · ${hhmm(10)}`)).toBeInTheDocument();
    expect(screen.getByText("report.md").className).toContain("line-through");
    expect(screen.getByText("需求.md").className).not.toContain("line-through");
  });

  it("一行一个文件：行高 32px，悬停给完整路径，文件名截断", () => {
    render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const row = screen.getByTitle("/work/需求.md");
    expect(row.className).toContain("h-8");
    expect(screen.getByText("需求.md").className).toContain("text-ellipsis");
  });

  it("点文件在系统文件管理器中显示，失败后提示原因", async () => {
    const user = userEvent.setup();
    render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await user.click(screen.getByText("需求.md"));
    expect(h.reveal).toHaveBeenCalledTimes(1);
    expect(h.reveal).toHaveBeenCalledWith(SPACE_ID, "/work/需求.md");
    h.reveal.mockRejectedValueOnce(new Error("文件不存在了"));
    await user.click(screen.getByText("登录页.md"));
    await vi.waitFor(() => expect(h.toasts).toEqual(["文件不存在了"]));
    h.reveal.mockRejectedValueOnce(new Error(""));
    await user.click(screen.getByText("登录页.md"));
    await vi.waitFor(() => expect(h.toasts.at(-1)).toBe("没能在文件管理器中显示这个文件。"));
  });

  it("文件已经被删：整行不是按钮，点了没反应", async () => {
    const user = userEvent.setup();
    render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const row = screen.getByTitle("/work/report.md");
    expect(row.tagName).not.toBe("BUTTON");
    expect(screen.queryByRole("button", { name: /report\.md/ })).toBeNull();
    await user.click(screen.getByText("report.md"));
    expect(h.reveal).not.toHaveBeenCalled();
  });

  it("空、加载中、读取失败", async () => {
    h.model = makeModel({ detail: makeDetail([]), library: ready([]) });
    const view = render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("库还是空的。")).toBeInTheDocument();
    expect(screen.queryByText(/个文件/)).toBeNull();
    h.model = makeModel({ detail: makeDetail([]), library: { status: "loading" } });
    view.rerender(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("加载中…")).toBeInTheDocument();
    h.model = makeModel({ detail: makeDetail([]), library: { status: "error", message: "目录读不了" } });
    view.rerender(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText(/读取失败：目录读不了/)).toBeInTheDocument();
    h.actions.reloadLibrary.mockClear();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(h.actions.reloadLibrary).toHaveBeenCalledTimes(1);
  });

  it("已归档：照常能看和定位文件，没有添加入口", () => {
    h.model = makeModel({ detail: makeDetail([], "archived"), library: ready(library) });
    render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("report.md")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /添加/ })).not.toBeInTheDocument();
  });

  it("开着时只在库变化时重读，结果通知和其他消息都不读", () => {
    render(<LibraryPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    h.actions.reloadLibrary.mockClear();
    act(() => h.live?.({ type: "message", entry: makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }) }));
    act(() => h.live?.({ type: "board", change: {} as never }));
    act(() => h.live?.({ type: "message", entry: makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done" }) }));
    expect(h.actions.reloadLibrary).not.toHaveBeenCalled();
    act(() => h.live?.({ type: "library-changed" }));
    expect(h.actions.reloadLibrary).toHaveBeenCalledTimes(1);
  });
});
