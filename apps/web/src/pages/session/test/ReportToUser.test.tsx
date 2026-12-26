import type { MessageBlock } from "@actspace/shared";
import { render, screen } from "@testing-library/react";
import { buildTurns, reportText } from "../../../sessions/turn-model";
import { buildTranscript } from "../../../sessions/transcript-model";
import { TurnView } from "../TurnView";

const report = (extra: Record<string, unknown> = {}) => ({ kind: "tool", id: "r", title: "向用户汇报", content: "", createdAt: "2026-12-25T00:00:01.000Z", space: { tool: "report_to_user", text: "首页已经改好了。" }, ...extra }) as unknown as MessageBlock;
const user = { kind: "user", id: "u", content: "做首页", createdAt: "2026-12-25T00:00:00.000Z" } as MessageBlock;
const read = { kind: "read", id: "f", filePath: "a.ts", displayText: "", createdAt: "2026-12-25T00:00:02.000Z" } as MessageBlock;
const reply = { kind: "assistant", id: "a", content: "完成", createdAt: "2026-12-25T00:00:03.000Z" } as MessageBlock;

const view = (blocks: MessageBlock[]) => {
  const [turn] = buildTurns(buildTranscript(blocks, { blocks: [], runId: null }));
  return render(<TurnView turn={turn!} active={false} approvalsByCall={new Map()} renderApproval={() => null} />);
};

it("shows a successful report as body text instead of a tool line", () => {
  view([user, report()]);
  expect(screen.getByText("首页已经改好了。")).toBeVisible();
  expect(screen.queryByText("向用户汇报")).toBeNull();
});

it("keeps the report outside the folded process", () => {
  view([user, report(), read, reply]);
  expect(screen.getByRole("button", { name: /查看过程|工作了/ })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("首页已经改好了。")).toBeVisible();
});

it("does not repeat a report the agent says again as plain text", () => {
  view([user, report(), { ...reply, content: "首页已经\n改好了。" } as MessageBlock]);
  expect(screen.getAllByText(/首页已经/)).toHaveLength(1);
});

it("drops the closing words after a report", () => {
  view([user, report(), { ...reply, content: "我已把结果汇报给用户。" } as MessageBlock]);
  expect(screen.getByText("首页已经改好了。")).toBeVisible();
  expect(screen.queryByText("我已把结果汇报给用户。")).toBeNull();
});

it("keeps failed, running and old calls as tool lines", () => {
  expect(reportText(report({ isError: true }))).toBeUndefined();
  expect(reportText(report({ status: "running" }))).toBeUndefined();
  expect(reportText(report({ space: undefined }))).toBeUndefined();
  view([user, report({ isError: true })]);
  expect(screen.getByText("向用户汇报")).toBeVisible();
});
