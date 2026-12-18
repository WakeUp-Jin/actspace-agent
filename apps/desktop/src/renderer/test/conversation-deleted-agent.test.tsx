import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { ClientSessionStore } from "@actspace/client/sessions";
import type { MessageBlock } from "@actspace/shared";
import { SessionProjectionProvider } from "../session";
import { resetAgentCache } from "../components/space/model/use-roster";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";
import { TestConversationView } from "./helpers/workbench";
import { projectionFixture } from "./projection-fixture";
import { setupBridge } from "./helpers/bridge";

// 《Agent 与名册》：删除 Agent 后它名下的会话保留为只读；读取中和读取失败不算已删除。
const messages: MessageBlock[] = [
  { kind: "user", id: "u1", content: "第一轮", createdAt: "2026-06-02T00:00:00.000Z" },
  { kind: "assistant", id: "a1", content: "好的", createdAt: "2026-06-02T00:00:01.000Z" },
];
const READ_ONLY = "这个 Agent 已被删除，会话只读";

function renderOwned(ownerAgentId: string | undefined) {
  const store = new ClientSessionStore();
  const base = projectionFixture("s");
  store.applyEnvelope({ ...base, snapshot: { ...base.snapshot, ...(ownerAgentId ? { ownerAgentId } : {}) } });
  return render(
    <TooltipProvider><RightPanelProvider>
      <SessionProjectionProvider sessionId="s" store={store}>
        <TestConversationView sessionId="s" messages={messages} isSessionReady onSend={() => undefined} onResendTurn={async () => undefined} />
      </SessionProjectionProvider>
    </RightPanelProvider></TooltipProvider>,
  );
}

afterEach(() => { cleanup(); resetAgentCache(); });

describe("会话的 Agent 已被删除", () => {
  it("名册确认已删除：输入框锁住并写明只读", async () => {
    setupBridge({ "agents.get": async () => ({ ok: true, value: null }) }, "space");
    renderOwned("agt_gone");
    const input = await screen.findByPlaceholderText(READ_ONLY);
    expect(input).toBeDisabled();
    expect(screen.queryByLabelText("输入框工具栏")).toBeNull();
  });

  it("读取失败不算已删除：输入框照常可用", async () => {
    setupBridge({ "agents.get": async () => ({ ok: false, code: "INTERNAL", message: "读不出来" }) }, "space");
    renderOwned("agt_flaky");
    await waitFor(() => expect(screen.getByRole("textbox")).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByPlaceholderText(READ_ONLY)).toBeNull();
    expect(screen.getByRole("textbox")).toBeEnabled();
  });

  it("名册里还有这个 Agent，或会话没有归属：不受影响", async () => {
    setupBridge({}, "space");
    const owned = renderOwned("agt_fe");
    await waitFor(() => expect(screen.getByRole("textbox")).toBeEnabled());
    expect(screen.queryByPlaceholderText(READ_ONLY)).toBeNull();
    owned.unmount();
    renderOwned(undefined);
    await waitFor(() => expect(screen.getByRole("textbox")).toBeEnabled());
    expect(screen.queryByPlaceholderText(READ_ONLY)).toBeNull();
  });
});
