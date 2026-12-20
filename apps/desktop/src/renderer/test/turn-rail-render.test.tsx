import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { TestConversationView } from "./helpers/workbench";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";

/**
 * 流式输出时轮次导航的渲染量（perf-memory-conventions §7）：每来一批文字只换最后一轮的回复，
 * 导航条最多重渲染最后一个刻度；回复长过预览能显示的范围之后，导航条整个不再渲染。
 *
 * 导航条的渲染次数数 `ConversationTurnRail`（它外面的 `TurnNavigator` 带 memo，自己不带）。
 * 刻度是模块内的组件，数它每次渲染都要做的一件事：问自己是不是当前轮。
 */
const counts = vi.hoisted(() => ({ rail: 0, markerChecks: 0 }));

vi.mock("../components/ConversationTurnRail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/ConversationTurnRail")>();
  return {
    ...actual,
    ConversationTurnRail: (props: Parameters<typeof actual.ConversationTurnRail>[0]) => { counts.rail++; return actual.ConversationTurnRail(props); },
  };
});
vi.mock("../components/conversation/active-turn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/conversation/active-turn")>();
  return {
    ...actual,
    createActiveTurn: () => {
      const turn = actual.createActiveTurn();
      return { ...turn, isActive: (id: string) => { counts.markerChecks++; return turn.isActive(id); } };
    },
  };
});

const BATCHES = 20;
const AT = "2026-12-20T00:00:00.000Z";

function history(turnCount: number): MessageBlock[] {
  return Array.from({ length: turnCount }, (_, index) => [
    { kind: "user" as const, id: `user-${index}`, content: `第 ${index + 1} 轮提问`, createdAt: AT },
    { kind: "assistant" as const, id: `assistant-${index}`, content: `第 ${index + 1} 轮回复`, createdAt: AT },
  ]).flat();
}

/** 渲染 `turnCount` 轮、最后一轮正在输出的会话，让导航条显示出来，再推 BATCHES 批文字；返回这几批里的渲染次数。 */
async function streamBatches(turnCount: number, replyAt: (batch: number) => string) {
  const settled = history(turnCount).slice(0, -1);
  const conversation = (reply: string) => (
    <TooltipProvider delayDuration={0}>
      <RightPanelProvider>
        <TestConversationView
          contextSnapshot={null}
          sessionId="session-1"
          isStreaming
          // 流式时来了一批文字：新的消息数组，只有最后一块是新对象。
          messages={[...settled, { kind: "assistant", id: `assistant-${turnCount - 1}`, content: reply, createdAt: AT }]}
        />
      </RightPanelProvider>
    </TooltipProvider>
  );
  const view = render(conversation(replyAt(-2)));
  await act(async () => {});
  // jsdom 没有布局：给出能滚动、够宽的视口，导航条才显示。
  const viewport = screen.getByLabelText("会话消息");
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1800 });
  Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 500 });
  Object.defineProperty(viewport, "clientWidth", { configurable: true, value: 900 });
  fireEvent.scroll(viewport);
  expect(screen.getByRole("navigation", { name: "会话轮次导航" }).querySelectorAll("button")).toHaveLength(turnCount);
  // 先推一批，让「当前轮」落到最后一轮，后面不再有切换。
  view.rerender(conversation(replyAt(-1)));

  const before = { ...counts };
  for (let batch = 0; batch < BATCHES; batch++) view.rerender(conversation(replyAt(batch)));
  expect(screen.getByLabelText("会话消息").textContent).toContain(replyAt(BATCHES - 1).slice(-20));
  view.unmount();
  return { rail: counts.rail - before.rail, markerChecks: counts.markerChecks - before.markerChecks };
}

describe("turn rail while a reply streams", () => {
  beforeEach(() => { window.localStorage.clear(); });

  it("re-renders one marker per batch of text however many turns there are", async () => {
    const short = (batch: number) => `正在输出第 ${batch} 批`;
    const few = await streamBatches(20, short);
    const many = await streamBatches(100, short);
    // 预览里的文字每批都在变，最后一个刻度要跟着更新。
    expect(few.rail).toBe(BATCHES);
    expect(few.markerChecks).toBeGreaterThan(0);
    expect(many).toEqual(few);
  }, 60_000);

  it("stops rendering once the reply has outgrown the preview", async () => {
    const long = (batch: number) => `${"字".repeat(2_400)}，第 ${batch} 批`;
    expect(await streamBatches(100, long)).toEqual({ rail: 0, markerChecks: 0 });
  }, 60_000);
});
