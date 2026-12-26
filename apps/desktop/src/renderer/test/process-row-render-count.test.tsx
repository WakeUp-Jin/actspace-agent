import { render } from "@testing-library/react";
import type { MessageBlock } from "@actspace/shared";
import { beforeEach, expect, it, vi } from "vitest";

const drawn = vi.hoisted(() => [] as string[]);
vi.mock("../components/messages/ToolLogLine", () => ({
  ToolLogLine: ({ message }: { message: { id: string } }) => { drawn.push(message.id); return <p>{message.id}</p>; },
}));

import { TurnView } from "../components/conversation/TurnView";
import { TooltipProvider } from "../components/ui/Tooltip";

// 和真实的流式一样：没落盘的块每次都是新对象，`createdAt` 是生成它的时刻。
let clock = 0;
const now = () => new Date(1_800_000_000_000 + (clock += 1)).toISOString();
const user: MessageBlock = { kind: "user", id: "u", content: "看看", createdAt: now() };
const read = (index: number, status: "completed" | "running" = "completed"): MessageBlock => ({
  kind: "read", id: `read-${index}`, filePath: `file-${index}.ts`, displayText: `Read file-${index}.ts`, status, createdAt: now(),
});
const setTurnElement = () => {};
const view = (messages: MessageBlock[]) => (
  <TooltipProvider>
    <TurnView turn={{ id: "u", user, messages } as never} isActive sessionId={null} setTurnElement={setTurnElement} />
  </TooltipProvider>
);

beforeEach(() => { drawn.length = 0; });

it("a running turn draws only the rows that changed, however many steps it already has", () => {
  for (const count of [40, 400]) {
    const steps = (length: number) => Array.from({ length }, (_, index) => read(index));
    const page = render(view([...steps(count), read(count, "running")]));
    expect(new Set(drawn).size).toBe(count + 1);

    // 最后一步有结果，后面又来一步：只画这两行。
    drawn.length = 0;
    page.rerender(view([...steps(count + 1), read(count + 1, "running")]));
    expect(new Set(drawn)).toEqual(new Set([`read-${count}`, `read-${count + 1}`]));

    // 回复一段一段写出来：步骤行一行也不画。
    page.rerender(view(steps(count + 2)));
    drawn.length = 0;
    for (const content of ["结", "结论", "结论是"]) page.rerender(view([...steps(count + 2), { kind: "assistant", id: "a", content, createdAt: now() }]));
    expect(drawn).toEqual([]);
    page.unmount();
  }
});
