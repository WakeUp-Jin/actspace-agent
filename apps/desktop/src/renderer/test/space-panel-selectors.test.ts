import { describe, expect, it } from "vitest";
import {
  COORD_TAB, buildEvents, feedEvents, groupMembers, memberLine, resolveParty, type SpaceEvent,
} from "../components/space/model/space-selectors";
import {
  feedClick, feedLine, filterNames, routeText, shortName, stabilizeEvents, toggleFilterKey,
} from "../components/space/panel/feed-model";
import {
  COORD, USER, agent, iso, makeDetail, makeEntry, makeMember, makeModel, makeNotice, makeTask, ready,
} from "./space-panel-fixtures";

const fe = makeMember("fe", { name: "前端", status: "working" });
const be = makeMember("be", { name: "后端", status: "awaiting-decision" });
const qa = makeMember("qa", { name: "测试", status: "idle" });
const detail = makeDetail([fe, be, qa]);

describe("groupMembers / memberLine", () => {
  it("按固定顺序分组，空组不出现", () => {
    const groups = groupMembers([qa, fe, be, makeMember("x", { status: "halted" })]);
    expect(groups.map((g) => g.status)).toEqual(["awaiting-decision", "working", "idle", "halted"]);
  });

  it("一句话：每种状态各自的写法", () => {
    const board = { spaceId: "s", version: 1, notices: [], tasks: [makeTask("T1", "fe", { status: "in-progress", title: "做登录页" }), makeTask("T2", "qa", { status: "done", title: "写用例" })] };
    expect(memberLine(fe, board)).toBe("做登录页");
    expect(memberLine(makeMember("qa", { status: "has-result" }), board)).toBe("✓ 写用例");
    expect(memberLine(qa, board)).toBe("上次：写用例");
    expect(memberLine(makeMember("z", { status: "idle" }), board)).toBe("还没有活");
    expect(memberLine(makeMember("z", { status: "stopped", pendingInbox: 2 }), board)).toBe("已停下 · 2 封来信等处理");
    expect(memberLine(makeMember("z", { status: "halted" }), board)).toBe("停住了，取回后恢复");
  });
});

describe("buildEvents / feedEvents", () => {
  const messages = [
    makeEntry({ kind: "agent", from: USER, to: [COORD] }), // 用户说的话不是信
    makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], preview: "去做登录页" }),
    makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done", preview: "做完了" }),
    makeEntry({ kind: "result", from: agent("be"), to: [COORD], outcome: "approval-wait", preview: "等批准" }),
    makeEntry({ kind: "external", from: { kind: "external", source: "feishu", name: "小王" }, to: [COORD], eventId: "e1", preview: "有人发来" }),
    makeEntry({ kind: "reply", from: COORD, to: [{ kind: "external", source: "feishu" }], eventId: "e1", preview: "收到" }),
    makeEntry({ kind: "reply", from: COORD, to: [{ kind: "external", source: "feishu" }], eventId: "lost", preview: "孤儿回复" }),
  ];
  const model = makeModel({
    detail,
    messages: ready(messages),
    board: {
      spaceId: "s", version: 3, tasks: [makeTask("T1", "fe", { status: "in-progress", note: "做了一半", updatedAt: iso(10) })],
      notices: [makeNotice("N1")],
    },
  });
  const events = buildEvents(model);

  it("动态逆序，不改变对话共享的升序事件，同一时间的顺序稳定", () => {
    const ordered = events.map((event) => event.key);
    const feed = feedEvents(events, new Set());
    expect(feed.map((event) => event.key)).toEqual([...ordered].reverse());
    expect(events.map((event) => event.key)).toEqual(ordered);
    expect(feedEvents(events, new Set())).toEqual(feed);
  });

  it("选两人只看直接往来，保留双向的派活和进展，排除加入、通知和面向用户的提醒", () => {
    const pair = feedEvents(events, new Set(["fe", COORD_TAB]));
    expect(pair.map((event) => event.type).sort()).toEqual(["board", "dispatch", "mail", "result"]);
    expect(feedEvents(events, new Set([COORD_TAB, "be"]))).toEqual([]);
    expect(feedEvents(events, new Set(["fe", "be"]))).toEqual([]);
  });

  it("同一人收发和群发都命中，双人排除含第三位收件人或外部收件人的消息", () => {
    const entries = [
      makeEntry({ kind: "agent", from: agent("be"), to: [agent("fe")] }),
      makeEntry({ kind: "agent", from: agent("fe"), to: [agent("be")] }),
      makeEntry({ kind: "agent", from: agent("fe"), to: [agent("be"), agent("qa")] }),
      makeEntry({ kind: "agent", from: agent("fe"), to: [agent("be"), USER] }),
    ];
    const timeline = buildEvents(makeModel({ detail, messages: ready(entries) }));
    expect(feedEvents(timeline, new Set(["be"])).filter((e) => e.type === "mail")).toHaveLength(4);
    expect(feedEvents(timeline, new Set(["fe", "be"])).map((e) => e.key)).toEqual(entries.slice(0, 2).reverse().map((entry) => `msg:${entry.id}`));
  });

  it("合并消息、看板、加入，按类型分好", () => {
    const types = events.map((e) => e.type);
    expect(types.filter((t) => t === "mail")).toHaveLength(1);
    expect(types).toContain("remind");
    expect(types).toContain("dispatch");
    expect(types).toContain("board");
    expect(types.filter((t) => t === "join")).toHaveLength(3);
    // 带回复的外部事件把回复折进自己
    expect(types.filter((t) => t === "external")).toHaveLength(1);
    expect(types.filter((t) => t === "reply")).toHaveLength(1);
  });

  it("动态里没有留下卡和提议；筛选按 involves 过滤", () => {
    expect(feedEvents(events, new Set()).every((e) => e.type !== "keep" && e.type !== "proposal")).toBe(true);
    const onlyQa = feedEvents(events, new Set(["qa"]));
    expect(onlyQa.every((e) => e.involves.includes("qa"))).toBe(true);
    expect(onlyQa.map((e) => e.type)).toContain("join");
    expect(feedEvents(events, new Set(["fe"])).length).toBeGreaterThan(onlyQa.length);
  });

  it("每类事件的行：结局名、等你决定、外部、对外回复、派活、加入", () => {
    const line = (type: SpaceEvent["type"]) => feedLine(events.find((e) => e.type === type)!, new Map());
    expect(feedLine(events.find((e) => e.type === "result")!, new Map())?.tag).toEqual({ label: "做完一轮", tone: "ok" });
    expect(line("remind")?.tag).toEqual({ label: "等你决定", tone: "warn" });
    expect(line("remind")?.to).toEqual([{ kind: "user" }]);
    expect(line("external")?.tag).toBeNull();
    expect(line("dispatch")).toMatchObject({ text: "任务 T1", taskId: "T1" });
    expect(line("join")?.solo).toBe(true);
    expect(line("join")?.text).toMatch(/^把 .+ 拉进来了$/);
    expect(feedLine({ key: "join:x", at: iso(1), involves: [COORD_TAB, "x"], type: "join", member: makeMember("x", { name: "小局", local: true }) }, new Map())?.text).toBe("新建了 小局，只在这个 Space");
    expect(feedLine(events.find((e) => e.type === "reply")!, new Map())?.reply).toEqual({ state: "sent" });
    expect(feedLine(events.find((e) => e.type === "reply")!, new Map([["lost", { stage: "reply-pending" as const }]]))?.reply).toEqual({ state: "pending" });
    expect(feedLine(events.find((e) => e.type === "reply")!, new Map([["lost", { stage: "reply-failed" as const, error: "断了" }]]))?.reply).toEqual({ state: "failed", error: "断了" });
    // 一批计划：只有协调 Agent，没有收信人；点它去看板上这一批的第一条。
    const plan: SpaceEvent = { key: "plan:4", at: iso(1), involves: [COORD_TAB], type: "plan", count: 7, taskId: "T3" };
    expect(feedLine(plan, new Map())).toEqual({ from: { kind: "coordinator" }, to: [], text: "计划了 7 条任务", tag: null });
    expect(feedClick(plan, detail)).toEqual({ kind: "board", target: { kind: "task", id: "T3" } });
    const notice = feedLine(events.find((e) => e.type === "board" && !e.task)!, new Map())!;
    expect(notice.text).toBe("发了通知：通知 N1");
    expect(notice.to).toHaveLength(3);
    expect(notice).toMatchObject({ toAll: true, tag: { label: "通知", tone: "muted" } });
  });

  it("点一行去哪：看板类去看板，其他去协调 Agent 或第一个还在的成员", () => {
    const click = (type: SpaceEvent["type"], pick?: (e: SpaceEvent) => boolean) => feedClick(events.find((e) => e.type === type && (pick?.(e) ?? true))!, detail);
    expect(click("dispatch")).toEqual({ kind: "board", target: { kind: "task", id: "T1" } });
    expect(click("board", (e) => e.type === "board" && !e.task)).toEqual({ kind: "board", target: { kind: "notice", id: "N1" } });
    expect(click("board", (e) => e.type === "board" && !!e.task)).toEqual({ kind: "board", target: { kind: "task", id: "T1" } });
    const mail = click("mail");
    expect(mail).toMatchObject({ kind: "tab", tab: COORD_TAB });
    const gone: SpaceEvent = { key: "msg:x", at: iso(1), involves: ["ghost", "qa"], type: "mail", entry: messages[1]! };
    expect(feedClick(gone, detail)).toMatchObject({ kind: "tab", tab: "qa" });
  });
});

describe("feed 小函数", () => {
  it("路线文字和筛选名字", () => {
    const a = resolveParty(detail, COORD);
    const names = ["fe", "be", "qa"].map((id) => resolveParty(detail, agent(id)));
    expect(routeText(a, names.slice(0, 1))).toBe("协调 Agent → 前端");
    expect(routeText(a, names)).toBe("协调 Agent → 前端等 3 人");
    expect(shortName(a)).toBe("协调");
    expect(shortName(names[0]!)).toBe("前端");
    expect(filterNames([COORD_TAB, "fe", "ghost"], detail)).toBe("协调 Agent、前端、已删除的 Agent");
    expect(toggleFilterKey(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFilterKey(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleFilterKey(["a", "b"], "c")).toEqual(["c"]);
  });

  it("沿用没变的事件对象", () => {
    const messages = [makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] })];
    const first = stabilizeEvents(new Map(), buildEvents(makeModel({ detail, messages: ready(messages) })));
    const second = stabilizeEvents(first.map, buildEvents(makeModel({ detail: makeDetail([fe, be, qa]), messages: ready(messages) })));
    const mail = (list: SpaceEvent[]) => list.find((e) => e.type === "mail");
    expect(mail(second.list)).toBe(mail(first.list));
  });
});
