import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { useTurnElements } from "../components/conversation/use-turn-elements";
import { PinnedTurnPrompt } from "../components/conversation/PinnedTurnPrompt";
import type { ConversationTurn } from "../components/conversation/turns";

type UserBlock = Extract<MessageBlock, { kind: "user" }>;
type TodoBlock = Extract<MessageBlock, { kind: "todo" }>;

const LONG_QUESTION = "macOS 拿到 profile 之后内核做了什么\n\n第二个问题：配置文件的语法分别对应沙箱什么模块？";

function user(id: string, content: string): UserBlock {
  return { kind: "user", id, content, createdAt: "2026-10-31T00:00:00.000Z" } as UserBlock;
}

function todo(): TodoBlock {
  return {
    kind: "todo",
    id: "todo-1",
    todos: [],
    totalCount: 5,
    completedCount: 2,
    revision: 1,
    displayText: "2 of 5 To-dos Completed",
    status: "running",
    createdAt: "2026-10-31T00:00:00.000Z",
  } as TodoBlock;
}

const TURNS: ConversationTurn[] = [
  { id: "t1", user: user("u1", LONG_QUESTION), messages: [todo()] },
  { id: "t2", user: user("u2", "那 Linux 上对应的机制是什么？"), messages: [] },
];

// jsdom 不排版：每个元素的位置从 data-top / data-bottom 读，测试里改这两个值模拟滚动。
let rectSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = Number((this as HTMLElement).dataset?.top ?? 0);
    const bottom = Number((this as HTMLElement).dataset?.bottom ?? 0);
    return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => rectSpy.mockRestore());

function Harness({ onJump, turns = TURNS }: { onJump?: (turnId: string) => void; turns?: ConversationTurn[] }) {
  const { getTurnElement, setTurnElement } = useTurnElements();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  return (
    <div>
      <div ref={scrollRef} data-testid="scroller" data-top="0" data-bottom="600">
        {turns.map((turn) => (
          <section ref={(element) => setTurnElement(turn.id, element)} key={turn.id} data-conversation-turn-id={turn.id} data-testid={`turn-${turn.id}`}>
            <div className="turn-prompt-card" data-testid={`card-${turn.id}`} />
          </section>
        ))}
      </div>
      <PinnedTurnPrompt getTurnElement={getTurnElement} scrollRef={scrollRef} turns={turns} className="w-full" onJump={onJump} />
    </div>
  );
}

function place(testId: string, top: number, bottom: number) {
  const element = screen.getByTestId(testId);
  element.dataset.top = String(top);
  element.dataset.bottom = String(bottom);
}

/** 第一轮从 0 开始、第二轮从 2000 开始；`scrollTop` 是滚过的距离。 */
function scrollTo(scrollTop: number) {
  place("turn-t1", 0 - scrollTop, 2000 - scrollTop);
  place("card-t1", 16 - scrollTop, 140 - scrollTop);
  place("turn-t2", 2000 - scrollTop, 3000 - scrollTop);
  place("card-t2", 2016 - scrollTop, 2070 - scrollTop);
  act(() => {
    fireEvent.scroll(screen.getByTestId("scroller"));
  });
}

describe("PinnedTurnPrompt", () => {
  it("提问卡片还看得见时不叠，滚出视野后叠一行提问和任务进度", async () => {
    render(<Harness />);
    scrollTo(0);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(screen.queryByTestId("pinned-turn-prompt")).not.toBeInTheDocument();

    scrollTo(400);
    const row = await screen.findByRole("button", { name: /^回到提问：macOS 拿到 profile 之后内核做了什么 第二个问题/ });
    // 一行，没有展开面板。
    expect(row).not.toHaveAttribute("aria-expanded");
    expect(screen.getByLabelText("任务 2/5")).toBeInTheDocument();
  });

  it("点击回到这一轮，不展开全文", async () => {
    const onJump = vi.fn();
    render(<Harness onJump={onJump} />);
    scrollTo(400);
    await userEvent.click(await screen.findByRole("button", { name: /^回到提问/ }));
    expect(onJump).toHaveBeenCalledWith("t1");
    expect(screen.queryByText((_, element) => element?.textContent === LONG_QUESTION && element.tagName === "DIV")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "跳到这条提问" })).not.toBeInTheDocument();
  });

  it("滚到下一轮后换成下一轮的提问；一轮快滚完时不叠", async () => {
    render(<Harness />);
    scrollTo(1950);
    await waitFor(() => expect(screen.queryByTestId("pinned-turn-prompt")).not.toBeInTheDocument());

    scrollTo(2200);
    expect(await screen.findByRole("button", { name: "回到提问：那 Linux 上对应的机制是什么？" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^任务/)).not.toBeInTheDocument();
  });

  it("流式时只有最后一轮的内容在变：不重挂滚动监听，也不读布局", async () => {
    const view = render(<Harness />);
    scrollTo(400);
    await screen.findByRole("button", { name: /^回到提问/ });
    const listen = vi.spyOn(screen.getByTestId("scroller"), "addEventListener");
    rectSpy.mockClear();
    // 每来一批文字 turns 都是新数组、最后一轮是新对象；首尾的 id 和条数不变。
    for (let batch = 0; batch < 100; batch++) {
      view.rerender(<Harness turns={[TURNS[0], { ...TURNS[1], messages: [{ kind: "assistant", id: "a2", content: `第 ${batch} 批`, createdAt: "2026-10-31T00:00:00.000Z" } as MessageBlock] }]} />);
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listen).not.toHaveBeenCalled();
    expect(rectSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^回到提问：macOS/ })).toBeInTheDocument();
  });

  it("轮次列表变了（新的一轮、前插历史）不等滚动就重新量一次", async () => {
    const view = render(<Harness />);
    scrollTo(2200);
    await screen.findByRole("button", { name: "回到提问：那 Linux 上对应的机制是什么？" });

    // 末尾多了一轮，排在视口顶部之上 100px 处。没有滚动事件。
    const appended = [...TURNS, { id: "t3", user: user("u3", "第三个问题"), messages: [] }];
    view.rerender(<Harness turns={appended} />);
    place("turn-t2", -1100, -100);
    place("turn-t3", -100, 900);
    place("card-t3", -84, -30);
    expect(await screen.findByRole("button", { name: "回到提问：第三个问题" })).toBeInTheDocument();

    // 前面插进一轮：原来的下标指到了别的轮，重新量之后还是第三轮。
    view.rerender(<Harness turns={[{ id: "t0", user: user("u0", "更早的提问"), messages: [] }, ...appended]} />);
    expect(screen.queryByTestId("pinned-turn-prompt")).not.toBeInTheDocument();
    place("turn-t0", -4000, -2200);
    expect(await screen.findByRole("button", { name: "回到提问：第三个问题" })).toBeInTheDocument();
  });

  it("只发批注的一轮写「N 条批注」，不是空行", async () => {
    const annotationOnly = { ...user("u1", ""), responseAnnotations: [{ annotationId: "a" }, { annotationId: "b" }] } as unknown as UserBlock;
    render(<Harness turns={[{ id: "t1", user: annotationOnly, messages: [] }, TURNS[1]]} />);
    scrollTo(400);
    expect(await screen.findByRole("button", { name: "回到提问：2 条批注" })).toBeInTheDocument();
  });
});
