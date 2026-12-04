import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { TooltipProvider } from "../components/ui/Tooltip";
import { listMockSessions } from "../mock/mock-db";
import { draftAgentStore } from "../session/draft-agent-store";
import { setupBridge } from "./helpers/bridge";

afterEach(() => draftAgentStore.set(null));

// 新建会话选的 Agent 经草稿带到第一次发送：App -> 会话网关 -> sessions.create（mock 和主进程一样把 agentId 记成会话的 ownerAgentId）。
describe("新建会话带 Agent", () => {
  it("草稿上选了 Agent，第一条消息建出的会话属于它，并清掉草稿", async () => {
    const handle = setupBridge();
    const user = userEvent.setup();
    render(<TooltipProvider><App /></TooltipProvider>);
    const box = await screen.findByRole("textbox");
    act(() => draftAgentStore.set("agt_my"));
    await user.type(box, "帮我看看结算页");
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(listMockSessions(handle.db).some((session) => session.ownerAgentId === "agt_my")).toBe(true));
    await waitFor(() => expect(draftAgentStore.get()).toBeNull());
  });

  it("不选 Agent（普通会话）时建出的会话不属于任何 Agent", async () => {
    const handle = setupBridge();
    const user = userEvent.setup();
    render(<TooltipProvider><App /></TooltipProvider>);
    const box = await screen.findByRole("textbox");
    await user.type(box, "随便聊聊");
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(listMockSessions(handle.db).length).toBeGreaterThan(0));
    expect(listMockSessions(handle.db).every((session) => !session.ownerAgentId)).toBe(true);
  });
});
