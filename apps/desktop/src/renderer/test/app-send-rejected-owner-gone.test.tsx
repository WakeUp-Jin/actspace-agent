import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { TooltipProvider } from "../components/ui/Tooltip";
import { resetAgentCache } from "../components/space/model/use-roster";
import { overrideBridge, setupBridge } from "./helpers/bridge";

afterEach(() => resetAgentCache());

const READ_ONLY = "这个 Agent 已被删除，会话只读";
const mine = { schemaVersion: 1, id: "agt_my", name: "我的", description: "", avatar: 0, model: null, scope: "global", origin: "user", createdAt: "2026-06-01T00:00:00.000Z" };

// 发送被服务以「找不到会话所属的 Agent」拒绝：界面转成已删除、只读，不继续可输入。
describe("发送被拒绝之后重新确认会话的 Agent", () => {
  it("Agent 已不在：输入框转成只读", async () => {
    let gone = false;
    setupBridge({
      // 名册里没有它，按 id 读到的记录还当它在；服务在发送时才确认它不在。
      "agents.watch": async () => ({ ok: true, value: [] }),
      "agents.get": async () => ({ ok: true, value: gone ? null : mine }),
    }, "space");
    const user = userEvent.setup();
    render(<TooltipProvider><App /></TooltipProvider>);
    await user.click(await screen.findByText("周报草稿"));
    const box = await screen.findByRole("textbox");
    await waitFor(() => expect(box).toBeEnabled());
    expect(screen.queryByPlaceholderText(READ_ONLY)).toBeNull();
    const submit = vi.fn(async () => { gone = true; throw new Error("找不到会话所属的 Agent，这条会话只读。"); });
    overrideBridge({ "tasks.submit": submit });
    await user.type(box, "再来一条");
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByPlaceholderText(READ_ONLY)).toBeDisabled());
  });
});
