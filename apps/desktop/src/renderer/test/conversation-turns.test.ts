import { describe, expect, it } from "vitest";
import { createActiveTurn } from "../components/conversation/active-turn";
import type { MessageBlock } from "@actspace/shared";
import {
  createTurnNavigationItems,
  finalAssistantMessages,
  getLatestTodoMessage,
  groupMessagesIntoTurns,
  hasToolLikeItem,
  pickActiveTurnId,
  splitTurnMessages,
  userInputHistory,
  workDurationMs,
} from "../components/conversation/turns";

function msg(kind: MessageBlock["kind"], id: string, extra: Record<string, unknown> = {}): MessageBlock {
  return { kind, id, content: id, createdAt: "2026-10-06T00:00:00.000Z", ...extra } as unknown as MessageBlock;
}

const ids = (messages: MessageBlock[]) => messages.map((message) => message.id);

describe("groupMessagesIntoTurns", () => {
  it("opens a user-less turn at a background notice and keeps the following replies in it", () => {
    const turns = groupMessagesIntoTurns([
      msg("user", "u1"),
      msg("assistant", "a1"),
      msg("background_notice", "n1", { renderKey: "n1-key", taskId: "bash_1", taskKind: "bash", title: "pnpm test", status: "completed" }),
      msg("bash", "b1"),
      msg("assistant", "a2"),
    ]);
    expect(turns.map((turn) => [turn.id, turn.user?.id ?? null, turn.notice?.id ?? null, ids(turn.messages)])).toEqual([
      ["u1", "u1", null, ["a1"]],
      ["n1-key", null, "n1", ["b1", "a2"]],
    ]);
  });

  it("keeps a notice read inside a running turn in that turn, where it was read", () => {
    const notice = { taskId: "sa-1", taskKind: "agent_message", title: "探索", status: "completed" };
    const turns = groupMessagesIntoTurns([
      msg("user", "u1"),
      msg("agent", "spawn"),
      msg("background_notice", "n1", { ...notice, opensTurn: false }),
      msg("assistant", "a1"),
      msg("background_notice", "n2", { ...notice, opensTurn: true }),
      msg("assistant", "a2"),
    ]);
    expect(turns.map((turn) => [turn.user?.id ?? null, turn.notice?.id ?? null, ids(turn.messages)])).toEqual([
      ["u1", null, ["spawn", "n1", "a1"]],
      [null, "n2", ["a2"]],
    ]);
  });

  it("hides subagent completion notices: the spawn card shows the result; a wake still starts a new turn", () => {
    const done = { taskId: "sa-1", taskKind: "subagent", title: "探索", status: "completed" };
    const turns = groupMessagesIntoTurns([
      msg("user", "u1"),
      msg("agent", "spawn"),
      msg("background_notice", "n1", { ...done, opensTurn: false }),
      msg("assistant", "a1"),
      msg("background_notice", "n2", { ...done, opensTurn: true }),
      msg("thinking", "t2"),
      msg("assistant", "a2"),
    ]);
    expect(turns.map((turn) => [turn.user?.id ?? null, turn.notice?.id ?? null, ids(turn.messages)])).toEqual([
      ["u1", null, ["spawn", "a1"]],
      [null, null, ["t2", "a2"]],
    ]);
  });

  it("starts a turn at each user message and keeps compaction and worktree preparation on their own", () => {
    const turns = groupMessagesIntoTurns([
      msg("status", "orphan"),
      msg("user", "u1", { renderKey: "u1-key" }),
      msg("thinking", "t1"),
      msg("assistant", "a1"),
      msg("context_compaction", "c1"),
      msg("assistant", "after-compaction"),
      msg("user", "u2"),
      msg("workspace_preparation", "w1"),
      msg("assistant", "a2"),
    ]);
    expect(turns.map((turn) => [turn.id, turn.user?.id ?? null, ids(turn.messages)])).toEqual([
      ["turn-orphan", null, ["orphan"]],
      ["u1-key", "u1", ["t1", "a1"]],
      ["c1", null, ["c1"]],
      ["turn-after-compaction", null, ["after-compaction"]],
      ["u2", "u2", []],
      ["w1", null, ["w1"]],
      ["turn-a2", null, ["a2"]],
    ]);
  });
});

describe("groupMessagesIntoTurns hideSpaceNotices", () => {
  const spaceNotice = (id: string, opensTurn: boolean) => msg("background_notice", id, { taskId: `space:${id}`, taskKind: "space", title: "09:12", status: "agent", content: "<agent_message from=\"后端\" role=\"member\">\n好\n</agent_message>", opensTurn });
  const shape = (turns: ReturnType<typeof groupMessagesIntoTurns>) => turns.map((turn) => [turn.user?.id ?? null, turn.notice?.id ?? null, ids(turn.messages)]);

  it("by default a Space notice is a normal notice (opens a turn, shown elsewhere)", () => {
    const turns = groupMessagesIntoTurns([spaceNotice("n1", true), msg("assistant", "a1")]);
    expect(shape(turns)).toEqual([[null, "n1", ["a1"]]]);
  });

  it("with the option the notice is dropped; the reply it woke still forms its own turn", () => {
    const turns = groupMessagesIntoTurns([msg("user", "u1"), msg("assistant", "a0"), spaceNotice("n1", true), msg("assistant", "a1"), spaceNotice("n2", false), msg("assistant", "a2")], { hideSpaceNotices: true });
    expect(shape(turns)).toEqual([["u1", null, ["a0"]], [null, null, ["a1", "a2"]]]);
  });

  it("other notices are untouched by the option", () => {
    const bash = msg("background_notice", "b1", { taskId: "bash_1", taskKind: "bash", title: "pnpm test", status: "completed", opensTurn: true });
    expect(shape(groupMessagesIntoTurns([bash, msg("assistant", "a1")], { hideSpaceNotices: true }))).toEqual([[null, "b1", ["a1"]]]);
  });
});

describe("splitTurnMessages", () => {
  it("treats only the trailing run of assistant messages as the final reply", () => {
    const messages = [msg("assistant", "narration"), msg("tool", "t"), msg("assistant", "r1"), msg("assistant", "r2")];
    const { workItems, finalReply } = splitTurnMessages(messages);
    expect(ids(workItems)).toEqual(["narration", "t"]);
    expect(ids(finalReply)).toEqual(["r1", "r2"]);
    expect(splitTurnMessages([msg("tool", "t")]).finalReply).toEqual([]);
    expect(ids(splitTurnMessages([msg("assistant", "only")]).workItems)).toEqual([]);
  });

  it("takes run failures out of the process so a partial reply before them stays the final reply", () => {
    const { workItems, finalReply, failures } = splitTurnMessages([msg("tool", "t"), msg("assistant", "partial"), msg("error", "failed")]);
    expect(ids(workItems)).toEqual(["t"]);
    expect(ids(finalReply)).toEqual(["partial"]);
    expect(ids(failures)).toEqual(["failed"]);
  });

  it("keeps the final reply out of the process when a plugin-edit result row lands after it", () => {
    const notice = msg("background_notice", "n", { taskId: "e", taskKind: "plugin-edit", title: "插件修改 e", status: "applied", opensTurn: false });
    const { workItems, finalReply, failures } = splitTurnMessages([msg("tool", "t"), msg("assistant", "reply"), notice]);
    expect(ids(workItems)).toEqual(["t"]);
    expect(ids(finalReply)).toEqual(["reply"]);
    expect(ids(failures)).toEqual(["n"]);
  });

  it("lists the final assistant messages of a turn", () => {
    const turn = { id: "u", user: null, messages: [msg("assistant", "a0"), msg("bash", "b"), msg("assistant", "a1")] };
    expect(ids(finalAssistantMessages(turn))).toEqual(["a1"]);
  });
});

describe("hasToolLikeItem", () => {
  it("counts thinking, bash, tool log lines and diffs, but not plain text, todo, status or run failures", () => {
    for (const kind of ["thinking", "bash", "read", "agent", "edit_diff", "write_diff"] as const) {
      expect(hasToolLikeItem([msg(kind, kind)])).toBe(true);
    }
    expect(hasToolLikeItem([msg("assistant", "a"), msg("todo", "todo"), msg("status", "s"), msg("error", "e"), msg("user", "u")])).toBe(false);
  });
});

describe("createTurnNavigationItems", () => {
  it("lists user turns with collapsed whitespace and marks only the last one pending while streaming", () => {
    const turns = groupMessagesIntoTurns([
      msg("assistant", "no-user"),
      msg("user", "u1", { content: "  first\n\n question " }),
      msg("tool", "t"),
      msg("assistant", "r1", { content: "line one\nline   two" }),
      msg("assistant", "r2", { content: "more" }),
      msg("user", "u2", { content: "second" }),
      msg("tool", "t2"),
    ]);
    expect(createTurnNavigationItems(turns, true)).toEqual([
      { id: "u1", input: "first question", reply: "line one line two more", pending: false },
      { id: "u2", input: "second", reply: null, pending: true },
    ]);
    expect(createTurnNavigationItems(turns, false).map((item) => item.pending)).toEqual([false, false]);
  });

  it("labels a turn that sent only annotations or attachments instead of leaving it blank", () => {
    const annotation = { annotationId: "a" };
    const turns = groupMessagesIntoTurns([
      msg("user", "u1", { content: "", responseAnnotations: [annotation, { annotationId: "b" }] }),
      msg("user", "u2", { content: "", attachments: [{ id: "f" }] }),
    ]);
    expect(createTurnNavigationItems(turns, false).map((item) => item.input)).toEqual(["2 条批注", "1 个附件"]);
  });

  it("previews only the start of a long reply, across blocks, without splitting a surrogate pair", () => {
    const preview = (...contents: string[]) => createTurnNavigationItems(
      groupMessagesIntoTurns([msg("user", "u"), ...contents.map((content, index) => msg("assistant", `a${index}`, { content }))]),
      false,
    )[0].reply;
    expect(preview("字".repeat(5_000))).toBe("字".repeat(2_000));
    // 两块之间的空行算 2 个字符：第二块只剩 2000 - 1500 - 2 = 498 个。
    expect(preview("x".repeat(1_500), "y".repeat(1_500), "z")).toBe(`${"x".repeat(1_500)} ${"y".repeat(498)}`);
    expect(preview(`${"a".repeat(1_999)}😀tail`)).toBe("a".repeat(1_999));
  });

  // 流式时来了一批文字：消息数组是新的，只有最后一块换成了新对象。
  it.each([1_000, 10_000])("hands back the same item for every unchanged turn when the last of %i turns grows", (count) => {
    const messages = Array.from({ length: count }, (_, index) => [msg("user", `u${index}`), msg("assistant", `a${index}`, { content: `reply ${index}` })]).flat();
    const before = createTurnNavigationItems(groupMessagesIntoTurns(messages), true);
    const frame = [...messages.slice(0, -1), msg("assistant", `a${count - 1}`, { content: `reply ${count - 1} and more` })];
    const after = createTurnNavigationItems(groupMessagesIntoTurns(frame), true);
    expect(after.filter((item, index) => item !== before[index])).toEqual([
      { id: `u${count - 1}`, input: `u${count - 1}`, reply: `reply ${count - 1} and more`, pending: true },
    ]);
  });

  it("keeps the streaming turn's item once its reply has outgrown the preview", () => {
    const user = msg("user", "u");
    const items = (reply: string) => createTurnNavigationItems(groupMessagesIntoTurns([user, msg("assistant", "a", { content: reply })]), true);
    const long = "字".repeat(3_000);
    const first = items(long)[0];
    expect(items(`${long}又来了一段`)[0]).toBe(first);
    // 还在预览范围里的回复每批文字都变，给新对象。
    expect(items("短")[0]).not.toBe(first);
  });

  it("takes the same final reply as splitTurnMessages, whatever sits at the end of the turn", () => {
    const reply = (...messages: MessageBlock[]) => createTurnNavigationItems(groupMessagesIntoTurns([msg("user", "u"), ...messages]), false)[0].reply;
    const a = msg("assistant", "a", { content: "甲" });
    const b = msg("assistant", "b", { content: "乙" });
    const pluginEdit = msg("background_notice", "n", { taskKind: "plugin-edit", opensTurn: false });
    const sequences: MessageBlock[][] = [
      [], [a], [a, b], [msg("tool", "t"), a, b], [a, msg("tool", "t"), b], [a, msg("error", "e"), b], [msg("tool", "t"), a, pluginEdit, b, msg("error", "e")],
      [a, msg("tool", "t")], [msg("error", "e")], [msg("assistant", "empty", { content: "" })],
    ];
    for (const messages of sequences) {
      const joined = splitTurnMessages(messages).finalReply.map((message) => (message as { content: string }).content).join("\n\n");
      expect(reply(...messages)).toBe(joined ? joined.replace(/\s+/g, " ").trim() : null);
    }
  });

  it("gives a new item when the final reply, or whether the turn is pending, changes", () => {
    const user = msg("user", "u");
    const reply = msg("assistant", "a", { content: "reply" });
    const item = (messages: MessageBlock[], streaming = false) => createTurnNavigationItems(groupMessagesIntoTurns(messages), streaming)[0];
    const first = item([user, reply]);
    expect(item([user, reply])).toBe(first);
    // 运行失败的错误排在轮次末尾，不算最终回复。
    expect(item([user, reply, msg("error", "failed")])).toBe(first);
    expect(item([user, reply], true)).toEqual({ ...first, pending: true });
    expect(item([user, msg("assistant", "a", { content: "edited" })]).reply).toBe("edited");
    // 回复后面又来了工具调用：前面那段成了过程里的旁白。
    expect(item([user, reply, msg("tool", "t")]).reply).toBeNull();
    expect(item([user, reply])).toEqual(first);
  });
});

describe("workDurationMs", () => {
  const at = (id: string, createdAt: string, kind: MessageBlock["kind"] = "tool") => msg(kind, id, { createdAt });

  it("measures from the first work item to the first reply, or to the last work item without a reply", () => {
    const work = [at("w1", "2026-10-06T00:00:00.000Z"), at("w2", "2026-10-06T00:00:05.000Z")];
    expect(workDurationMs(work, [at("r", "2026-10-06T00:00:12.000Z", "assistant")])).toBe(12_000);
    expect(workDurationMs(work, [])).toBe(5_000);
  });

  it("gives no duration without work items or with an unreadable time", () => {
    expect(workDurationMs([], [at("r", "2026-10-06T00:00:12.000Z", "assistant")])).toBeUndefined();
    expect(workDurationMs([at("w", "not a date")], [])).toBeUndefined();
  });
});

describe("getLatestTodoMessage", () => {
  it("returns the last todo list in the turn", () => {
    expect(getLatestTodoMessage([msg("todo", "old"), msg("tool", "t"), msg("todo", "new"), msg("assistant", "a")])?.id).toBe("new");
    expect(getLatestTodoMessage([msg("assistant", "a")])).toBeUndefined();
  });
});

describe("userInputHistory", () => {
  it("keeps non-empty user inputs in order", () => {
    expect(userInputHistory([
      msg("user", "u1", { content: "first" }),
      msg("assistant", "a", { content: "reply" }),
      msg("user", "u2", { content: "" }),
      msg("user", "u3", { content: "second" }),
    ])).toEqual(["first", "second"]);
  });
});

describe("pickActiveTurnId", () => {
  const items = ["a", "b", "c", "d"].map((id) => ({ id, input: id, reply: null, pending: false }));

  it("picks the last turn whose top has passed the reading line", () => {
    const tops: Record<string, number> = { a: -400, b: 50, c: 150, d: 600 };
    expect(pickActiveTurnId(items, (id) => tops[id], 100)).toBe("b");
    expect(pickActiveTurnId(items, (id) => tops[id], 150)).toBe("c");
    expect(pickActiveTurnId(items, (id) => tops[id], -500)).toBe("a");
  });

  it.each([1_000, 10_000])("bounds layout reads around the previous turn for %i turns", (count) => {
    const turns = Array.from({ length: count }, (_, i) => ({ id: String(i) }));
    let reads = 0;
    const top = (id: string) => { reads++; return Number(id) * 100; };
    const cursor = { current: count - 1 };
    for (const index of [count - 2, count - 3, count - 3, count - 2]) {
      reads = 0;
      expect(pickActiveTurnId(turns, top, index * 100 + 30, cursor)).toBe(String(index));
      expect(reads).toBeLessThanOrEqual(4);
    }
    reads = 0;
    expect(pickActiveTurnId(turns, top, 340, cursor)).toBe("3");
    expect(reads).toBeLessThanOrEqual(18);
  });

  it("skips turns that are not mounted and handles an empty list", () => {
    const tops: Record<string, number | undefined> = { a: undefined, b: undefined, c: 10, d: 900 };
    expect(pickActiveTurnId(items, (id) => tops[id], 100)).toBe("c");
    expect(pickActiveTurnId([], () => 0, 100)).toBeNull();
  });

  it("never picks or measures a turn before the first mounted one", () => {
    // 会话区只挂载末尾一段：a、b 没挂载。阅读线在所有挂载的轮上面时取第一个挂载的，不退到 a。
    const tops: Record<string, number | undefined> = { a: undefined, b: undefined, c: 300, d: 900 };
    const asked: string[] = [];
    const top = (id: string) => { asked.push(id); return tops[id]; };
    expect(pickActiveTurnId(items, top, 100, { current: 0 }, 2)).toBe("c");
    expect(pickActiveTurnId(items, top, 400, { current: 3 }, 2)).toBe("c");
    expect(pickActiveTurnId(items, top, 950, { current: 0 }, 2)).toBe("d");
    expect(asked).not.toContain("a");
    expect(asked).not.toContain("b");
    // 挂载的轮里没有一项在导航里（末尾一段全是通知唤醒的轮）。
    expect(pickActiveTurnId(items, top, 100, { current: 0 }, items.length)).toBeNull();
  });
});

describe("isSafeWorkspaceRelativePath", () => {
  it("accepts plain relative paths and rejects absolute, drive-letter and parent paths", async () => {
    const { isSafeWorkspaceRelativePath } = await import("../components/conversation/use-workspace-file-links");
    expect(["src/a.ts", "a.ts", "dir\\file.ts", "..hidden/x"].map(isSafeWorkspaceRelativePath)).toEqual([true, true, true, true]);
    expect(["", ".", "/etc/passwd", "C:\\x", "c:/x", "../x", "a/../../x", "a\\..\\x"].map(isSafeWorkspaceRelativePath)).toEqual(Array(8).fill(false));
  });
});

describe("turn rail selection", () => {
  it.each([1_000, 10_000])("only notifies the previous and next markers among %i turns", (count) => {
    const active = createActiveTurn();
    const notified: number[] = [];
    const unsubscribe = Array.from({ length: count }, (_, index) =>
      active.subscribe(String(index), () => notified.push(index)));
    active.select("0");
    active.select(String(count - 1));
    active.select(String(count - 1));
    expect(notified).toEqual([0, 0, count - 1]);
    expect(active.isActive("0")).toBe(false);
    expect(active.isActive(String(count - 1))).toBe(true);
    unsubscribe[count - 1]();
    active.select(null);
    expect(notified).toHaveLength(3);
  });
});
