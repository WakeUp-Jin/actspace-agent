import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockContextSnapshot } from "./fixtures/workbenchFixture";
import { Composer } from "../components/Composer";
import { ComposerSendErrorAlert } from "../components/composer/ComposerNotices";
import { TooltipProvider } from "../components/ui/Tooltip";
import { RunTargetContext } from "../target/run-target-context";
import { legacyRunTarget } from "./helpers/workbench";

afterEach(() => cleanup());

function renderComposer(engine: boolean) {
  const send = vi.fn();
  const runTarget = legacyRunTarget({ executionContext: { runLocation: "this_mac", gitContext: null } });
  render(
    <RunTargetContext.Provider value={runTarget}>
      <TooltipProvider delayDuration={0}>
        <Composer
          surface="followup"
          sessionId="ses_1"
          engine={engine}
          models={[]}
          contextSnapshot={mockContextSnapshot}
          onSend={send}
          permissionControl={<span>权限</span>}
        />
      </TooltipProvider>
    </RunTargetContext.Provider>,
  );
  return send;
}

describe("外部引擎会话的输入框", () => {
  it.each([
    ["HostError: NO_MODEL_CONFIGURED: 外部引擎不可用，请检查安装和登录状态。", "外部引擎不可用，请检查安装和登录状态。"],
    ["HostError: NO_MODEL_CONFIGURED: 请先设置可用的聊天模型。", "请先设置可用的聊天模型。"],
    ["Error: Model is not published by this Host", "所选模型已不可用，请重新选择模型。"],
    ["Error: spawn D:\\测试路径\\engine.exe ENOENT", "发送失败，请稍后重试。"],
    ["HostError: NO_MODEL_CONFIGURED: failed to read D:\\测试路径\\file", "发送失败，请稍后重试。"],
    ["Error: internal implementation detail", "发送失败，请稍后重试。"],
  ])("显示可操作的提示，隐藏 IPC 细节 %s", (cause, text) => {
    render(<ComposerSendErrorAlert message={`Error invoking remote method 'runtime-v2:fixed-renderer:create-session': ${cause}`} />);
    expect(screen.getByRole("alert").textContent).toBe(text);
  });

  it("没有可用模型时也能发；不显示模型切换，状态行没有统计和上下文圆环，只剩位置和权限", async () => {
    const send = renderComposer(true);
    expect(screen.queryByRole("button", { name: /未连接模型|模型/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /上下文用量/ })).toBeNull();
    expect(screen.getByText("权限")).toBeInTheDocument();
    expect(screen.getByText("本机")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox"), "你好");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("你好", { mode: "agent", selectedSkills: [] });
  });

  it("普通会话照旧：有模型入口和上下文圆环", () => {
    renderComposer(false);
    expect(screen.getByRole("button", { name: /未连接模型/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /上下文用量/ })).toBeInTheDocument();
  });
});

describe("外部引擎成员的右栏「+」菜单", () => {
  it("没有「上下文」；普通成员和协调 Agent 还有", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const { SpaceObjectMenu } = await import("../components/space/panel/SpaceObjectMenu");
    const { viewActions, SPACE_PANELS } = await import("../components/space/model/view-store");
    const user = userEvent.setup();
    viewActions.openTab("spc_x", "agt_codex");
    const { unmount } = render(<SpaceObjectMenu spaceId="spc_x" />);
    const trigger = screen.getByRole("button", { name: "添加面板" });
    expect(trigger).toHaveAttribute("aria-disabled", "true");
    act(() => {
      for (const panel of SPACE_PANELS) viewActions.closeSpacePanel("spc_x", panel);
    });
    await user.click(trigger);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["成员", "看板", "库", "动态", "统计", "指令"]);
    expect(screen.queryByRole("menuitem", { name: "上下文" })).toBeNull();
    unmount();
    for (const panel of SPACE_PANELS) viewActions.openSpacePanel("spc_x", "agt_codex", panel);
    viewActions.openTab("spc_x", "agt_fe");
    render(<SpaceObjectMenu spaceId="spc_x" />);
    await user.click(screen.getByRole("button", { name: "添加面板" }));
    expect(await screen.findByRole("menuitem", { name: "上下文" })).toBeInTheDocument();
    act(() => viewActions.forgetSpace("spc_x"));
  });
});

describe("外部引擎会话的斜杠菜单和「+」面板", () => {
  async function slashOptions(engine: boolean) {
    renderComposer(engine);
    const user = userEvent.setup();
    await user.click(screen.getByRole("textbox"));
    await user.keyboard("/");
    return screen.queryAllByRole("option");
  }

  it("引擎会话只列出 Skills；普通会话还有压缩、状态、换模式", async () => {
    const engineOptions = (await slashOptions(true)).map((option) => option.textContent ?? "");
    expect(engineOptions.some((text) => text.startsWith("review"))).toBe(false);
    for (const gone of ["compact", "status", "plan", "agent", "side"]) expect(engineOptions.some((text) => text.includes(gone))).toBe(false);
    cleanup();
    const normalOptions = (await slashOptions(false)).map((option) => option.textContent ?? "");
    for (const kept of ["compact", "status"]) expect(normalOptions.some((text) => text.startsWith(kept))).toBe(true);
  });

  it("「+」面板不列 Plan、Chat 模式", async () => {
    renderComposer(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加 Agent、上下文或工具" }));
    await screen.findByRole("dialog");
    expect(screen.queryByText("Plan")).toBeNull();
    expect(screen.queryByText("Chat")).toBeNull();
  });
});
