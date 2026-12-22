import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TestWorkbenchLayout } from "./helpers/workbench";
import { setupBridge } from "./helpers/bridge";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { clearSpaceToast } from "../components/space/toast/space-toast";

type WorkbenchProps = Parameters<typeof TestWorkbenchLayout>[0];

const sessions: WorkbenchProps["sessions"] = [
  { id: "session-a", title: "普通会话 A", updatedAt: new Date().toISOString(), agentRunCount: 0, workspaceRoot: "/tmp/workspace" },
];

function renderWorkbench() {
  return render(
    <RightPanelProvider>
      <TestWorkbenchLayout sessions={sessions} activeSessionId="session-a" title="普通会话 A" messages={[]} contextSnapshot={null} selectedWorkspaceRoot="/tmp/workspace" />
    </RightPanelProvider>,
  );
}

const originalInnerWidth = window.innerWidth;
const setViewportWidth = (width: number) => Object.defineProperty(window, "innerWidth", { configurable: true, value: width });

describe("Space 入口", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setViewportWidth(1600);
    setupBridge({}, "space");
    act(() => viewStore.reset());
  });
  afterEach(() => {
    // 先卸载再复位：还停在 Space 页时复位，外壳发现「没有在看的 Space」会再进第一个 Space、重新读它，读完已经在 act 之外。
    cleanup();
    window.localStorage.clear();
    setViewportWidth(originalInnerWidth);
    act(() => { viewStore.reset(); clearSpaceToast(); });
  });

  it("左栏有「新建 Space」「Agent 名册」入口，没有「演示」字样，也没有开发开关", async () => {
    renderWorkbench();
    expect(screen.getAllByRole("button", { name: /新建 Space/ })[0]!).toBeTruthy();
    expect(screen.getByRole("button", { name: /Agent 名册/ })).toBeTruthy();
    expect(document.body.textContent).not.toContain("演示");
    expect(document.body.textContent).not.toContain("Actor");
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Space" })).getAllByRole("button").length).toBeGreaterThan(0));
  });

  it("点左栏的 Space 行：标题栏中间出现标签栏，协调 Agent 标签固定在最左", async () => {
    const user = userEvent.setup();
    renderWorkbench();
    const section = await screen.findByRole("region", { name: "Space" });
    const row = await within(section).findByRole("button", { name: /结算页改版/ });
    await user.click(row);
    const tabs = await screen.findByRole("tablist", { name: "Space 标签" });
    expect(within(tabs).getAllByRole("tab")[0]!.textContent).toContain("协调 Agent");
    expect(viewStore.getState().spaceId).toBeTruthy();
  });

  it("点「Agent 名册」：进名册页，标题栏写 Agent 名册，没有右栏开关", async () => {
    const user = userEvent.setup();
    renderWorkbench();
    await user.click(screen.getByRole("button", { name: /Agent 名册/ }));
    // 标题栏和名册页各有一个这样的 h1。名册页是懒加载的，出现得早晚不定，所以不能要求「只找到一个」，这里认标题栏上的那个。
    const headings = await screen.findAllByText("Agent 名册", { selector: "h1, h1 *" });
    expect(headings.filter((heading) => heading.closest("h1")?.classList.contains("chrome-title"))).toHaveLength(1);
    expect(screen.queryByTitle("打开右侧面板")).toBeNull();
    expect(screen.queryByTitle("关闭右侧面板")).toBeNull();
  });

  it("点「新建 Space」：弹出新建弹窗，名字为空时「建好并进入」置灰", async () => {
    const user = userEvent.setup();
    renderWorkbench();
    await user.click(screen.getAllByRole("button", { name: /新建 Space/ })[0]!);
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByRole("button", { name: "建好并进入" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("窄窗口（≤900）：从抽屉进 Space，右栏打开后是 Space 的固定标签，不是普通会话的对象菜单", async () => {
    setViewportWidth(800);
    const user = userEvent.setup();
    renderWorkbench();
    await user.click(await screen.findByTitle("展开侧栏"));
    const overlay = await screen.findByTestId("compact-sidebar-overlay");
    const row = await within(await within(overlay).findByRole("region", { name: "Space" })).findByRole("button", { name: /结算页改版/ });
    await user.click(row);
    await screen.findByRole("tablist", { name: "Space 标签" });
    await user.click(screen.getByTitle("打开右侧面板"));
    const panel = await screen.findByTestId("compact-right-panel-overlay");
    // The drawer mounts before Vite finishes importing the lazy SpaceRightPanel on a cold run.
    expect(await within(panel).findByRole("tab", { name: /成员/ }, { timeout: 10_000 })).toBeTruthy();
    expect(within(panel).queryByText("侧边对话")).toBeNull();
  });
  describe("从设置返回应用", () => {
    const openSettingsAndBack = async (user: ReturnType<typeof userEvent.setup>) => {
      // 右栏默认停在成员，成员行的齿轮也叫「设置」；左栏底部那个带文字。
      await user.click(screen.getAllByRole("button", { name: "设置" }).find((button) => button.textContent === "设置")!);
      await user.click(await screen.findByRole("button", { name: "返回应用" }, { timeout: 10_000 }));
    };

    it("在 Space 的成员标签里点设置再返回：回到原 Space 和原标签", async () => {
      const user = userEvent.setup();
      renderWorkbench();
      const row = await within(await screen.findByRole("region", { name: "Space" })).findByRole("button", { name: /结算页改版/ });
      await user.click(row);
      await screen.findByRole("tablist", { name: "Space 标签" });
      const spaceId = viewStore.getState().spaceId!;
      act(() => viewActions.openTab(spaceId, "agt_fe"));
      await waitFor(() => expect(screen.getAllByRole("tab", { selected: true })[0]!.textContent).not.toContain("协调 Agent"));
      const activeTabText = screen.getAllByRole("tab", { selected: true })[0]!.textContent;

      await openSettingsAndBack(user);

      const tabs = await screen.findByRole("tablist", { name: "Space 标签" });
      expect(viewStore.getState().spaceId).toBe(spaceId);
      expect(within(tabs).getAllByRole("tab", { selected: true })[0]!.textContent).toBe(activeTabText);
    });

    it("在名册页点设置再返回：回到名册页", async () => {
      const user = userEvent.setup();
      renderWorkbench();
      await user.click(screen.getByRole("button", { name: /Agent 名册/ }));
      expect((await screen.findAllByText("Agent 名册", { selector: "h1, h1 *" })).length).toBeGreaterThan(0);
      await openSettingsAndBack(user);
      expect((await screen.findAllByText("Agent 名册", { selector: "h1, h1 *" })).length).toBeGreaterThan(0);
      expect(screen.queryByLabelText("消息输入框")).toBeNull();
    });

    it("在普通会话里点设置再返回：回到原会话", async () => {
      const user = userEvent.setup();
      renderWorkbench();
      await user.type(screen.getByLabelText("消息输入框"), "原会话草稿");
      await openSettingsAndBack(user);
      expect(screen.getByLabelText("消息输入框")).toHaveValue("原会话草稿");
      expect(screen.queryByRole("tablist", { name: "Space 标签" })).toBeNull();
    });
  });
});
