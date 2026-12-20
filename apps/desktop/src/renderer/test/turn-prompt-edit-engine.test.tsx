import { act, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { TestConversationView } from "./helpers/workbench";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";

// 引擎会话（Claude Code、Codex）没有编辑重发的入口（外部引擎 Agent 设计规范第 14 节）：只让「会话所属 Agent」这一项读出引擎 Agent。
const owner = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("../session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session")>();
  return {
    ...actual,
    useProjectionSelect: ((selector: { name: string }, ...rest: unknown[]) => (selector.name === "selectOwnerAgentId" ? owner.id : (actual.useProjectionSelect as (...args: unknown[]) => unknown)(selector, ...rest))) as typeof actual.useProjectionSelect,
  };
});

const at = "2026-11-07T00:00:00.000Z";
const messages: MessageBlock[] = [
  { kind: "user", id: "v2-10", renderKey: "turn:run-1:user:0", runId: "run-1", sourceSeq: 10, content: "第 1 轮提问", createdAt: at },
  { kind: "assistant", id: "v2-11", renderKey: "turn:run-1:assistant:0", runId: "run-1", sourceSeq: 11, content: "第 1 轮回复", createdAt: at },
];

function renderConversation() {
  return render(
    <TooltipProvider delayDuration={0}>
      <RightPanelProvider>
        <TestConversationView contextSnapshot={null} sessionId="session-1" messages={messages} onResendTurn={vi.fn()} />
      </RightPanelProvider>
    </TooltipProvider>,
  );
}
const card = () => screen.getByText("第 1 轮提问").closest(".turn-prompt-card") as HTMLElement;

describe("引擎会话的提问卡", () => {
  it("普通 Agent 的会话可以编辑", async () => {
    owner.id = null;
    renderConversation();
    await act(async () => {});
    expect(card()).toHaveAttribute("data-editable", "true");
  });

  it.each(["agt_claude-code", "agt_codex"])("%s 的会话没有编辑入口", async (id) => {
    owner.id = id;
    renderConversation();
    await act(async () => {});
    expect(card()).not.toHaveAttribute("data-editable", "true");
  });
});
