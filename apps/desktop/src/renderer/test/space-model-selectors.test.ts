import { describe, expect, it } from "vitest";
import type { SubscriptionProposal } from "@actspace/shared";
import {
  COORD_TAB, GROUP_ORDER, buildEvents, conversationEvents, feedEvents, groupMembers, partyKey, pillCounts, resolveParty,
  tabDot, tabInfo, tabKeyOfSession, waitedText, type SpaceEvent,
} from "../components/space/model/space-selectors";
import { COORD, NOW, USER, agent, iso, makeDetail, makeEntry, makeMember, makeModel, makeNotice, makeTask, ready } from "./space-panel-fixtures";

describe("groupMembers 状态分组顺序", () => {
  const all = [
    makeMember("halted", { status: "halted" }),
    makeMember("idle", { status: "idle" }),
    makeMember("stopped", { status: "stopped" }),
    makeMember("result", { status: "has-result" }),
    makeMember("working", { status: "working" }),
    makeMember("error", { status: "error" }),
    makeMember("wait", { status: "awaiting-decision" }),
  ];

  it("等你决定、出错、工作中、有结果、已停下、空闲、停住", () => {
    expect(groupMembers(all).map((group) => group.status)).toEqual([
      "awaiting-decision", "error", "working", "has-result", "stopped", "idle", "halted",
    ]);
    expect(GROUP_ORDER).toEqual(["awaiting-decision", "error", "working", "has-result", "stopped", "idle", "halted"]);
  });

  it("空组不出现，同组内保持传入顺序", () => {
    const groups = groupMembers([makeMember("b", { status: "idle" }), makeMember("a", { status: "idle" })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.agentId)).toEqual(["b", "a"]);
    expect(groupMembers([])).toEqual([]);
  });

  it("归档的 Space：后端把所有成员状态算成「停住」，全部归到一组", () => {
    const halted = ["a", "b", "c"].map((id) => makeMember(id, { status: "halted" }));
    const groups = groupMembers(halted);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.status).toBe("halted");
    expect(groups[0]?.members).toHaveLength(3);
  });
});

describe("pillCounts / tabDot", () => {
  it("协调 Agent 也算进胶囊；已停下、停住、等你决定不出胶囊；0 不显示", () => {
    const detail = makeDetail(
      [makeMember("a", { status: "working" }), makeMember("b", { status: "stopped" }), makeMember("c", { status: "halted" }), makeMember("d", { status: "awaiting-decision" })],
      "active", "working",
    );
    expect(pillCounts(detail)).toEqual([{ status: "working", count: 2 }]);
  });

  it("标签上的点只认等你决定 / 出错 / 有结果", () => {
    expect(tabDot("awaiting-decision")).toBe("awaiting");
    expect(tabDot("error")).toBe("error");
    expect(tabDot("has-result")).toBe("result");
    for (const status of ["working", "idle", "stopped", "halted"] as const) expect(tabDot(status)).toBeNull();
  });
});

describe("tabInfo / tabKeyOfSession", () => {
  const detail = makeDetail([makeMember("fe", { name: "前端", status: "working" })], "active", "awaiting-decision");

  it("协调 Agent：固定名字、没有 agentId 和 member，状态取 coordinator", () => {
    expect(tabInfo(detail, COORD_TAB)).toEqual({
      key: COORD_TAB, sessionId: "ses_coord", agentId: null, name: "协调 Agent", status: "awaiting-decision", member: null,
    });
  });

  it("成员：名字、会话、状态来自成员视图", () => {
    const info = tabInfo(detail, "fe");
    expect(info).toMatchObject({ key: "fe", sessionId: "ses_fe", agentId: "fe", name: "前端", status: "working" });
    expect(info?.member?.agentId).toBe("fe");
  });

  it("已移出的成员：找不到，返回 null（调用方回到协调 Agent）", () => {
    expect(tabInfo(detail, "gone")).toBeNull();
  });

  it("会话 id 反查标签", () => {
    expect(tabKeyOfSession(detail, "ses_coord")).toBe(COORD_TAB);
    expect(tabKeyOfSession(detail, "ses_fe")).toBe("fe");
    expect(tabKeyOfSession(detail, "ses_nobody")).toBeNull();
  });
});

describe("resolveParty / partyKey", () => {
  const detail = makeDetail([makeMember("fe", { name: "前端", avatar: 4, local: true })]);

  it("用户、协调 Agent、外部来源（没名字用来源名）", () => {
    expect(resolveParty(detail, USER)).toEqual({ kind: "user" });
    expect(resolveParty(detail, COORD)).toEqual({ kind: "coordinator", key: COORD_TAB, name: "协调 Agent" });
    expect(resolveParty(detail, { kind: "external", source: "feishu" })).toEqual({ kind: "external", source: "feishu", name: "feishu" });
    expect(resolveParty(detail, { kind: "external", source: "feishu", name: "小王" })).toMatchObject({ name: "小王" });
  });

  it("成员 Agent 取成员视图；已移出的（对象被删）用记下的名字或「已删除的 Agent」", () => {
    expect(resolveParty(detail, agent("fe"))).toEqual({ kind: "agent", key: "fe", name: "前端", avatar: 4, local: true, deleted: false });
    expect(resolveParty(detail, { kind: "agent", agentId: "gone", name: "旧同事" })).toMatchObject({ name: "旧同事", deleted: true, avatar: null });
    expect(resolveParty(detail, agent("gone"))).toMatchObject({ name: "已删除的 Agent", deleted: true });
  });

  it("partyKey：只有协调 Agent 和 Agent 有标签", () => {
    expect(partyKey(COORD)).toBe(COORD_TAB);
    expect(partyKey(agent("fe"))).toBe("fe");
    expect(partyKey(USER)).toBeNull();
    expect(partyKey({ kind: "external", source: "x" })).toBeNull();
  });
});

describe("buildEvents", () => {
  const fe = makeMember("fe", { name: "前端", joinedAt: iso(500) });
  const be = makeMember("be", { name: "后端", joinedAt: iso(400) });
  const detail = makeDetail([fe, be]);
  const byType = (events: SpaceEvent[], type: SpaceEvent["type"]) => events.filter((event) => event.type === type);

  it("没有详情时是空", () => {
    expect(buildEvents(makeModel({ detail: null }))).toEqual([]);
  });

  it("分类：派活 / 结果 / 提醒 / 加入；用户自己说的话不算信", () => {
    const entries = [
      makeEntry({ kind: "agent", from: USER, to: [COORD] }),
      makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }),
      makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done" }),
      makeEntry({ kind: "result", from: agent("be"), to: [COORD], outcome: "approval-wait" }),
    ];
    const events = buildEvents(makeModel({
      detail, messages: ready(entries),
      board: { spaceId: "s", version: 1, notices: [], tasks: [makeTask("T1", "fe", { createdAt: iso(100), updatedAt: iso(100) })] },
    }));
    expect(byType(events, "mail")).toHaveLength(1);
    expect(byType(events, "result")).toHaveLength(1);
    expect(byType(events, "remind")).toHaveLength(1);
    expect(byType(events, "dispatch")).toHaveLength(1);
    expect(byType(events, "join").map((event) => event.key)).toEqual(["join:fe", "join:be"]);
    expect(events.every((event) => event.type !== "mail" || event.entry.from.kind !== "user")).toBe(true);
    // 提醒涉及发出提醒的成员和协调 Agent
    expect([...(byType(events, "remind")[0]?.involves ?? [])].sort()).toEqual([COORD_TAB, "be"].sort());
  });

  it("外部事件和它的回复折叠成一条；没有对上事件的回复单独成行", () => {
    const external = { kind: "external" as const, source: "feishu", name: "小王" };
    const entries = [
      makeEntry({ kind: "external", from: external, to: [COORD], eventId: "e1" }),
      makeEntry({ kind: "reply", from: COORD, to: [{ kind: "external", source: "feishu" }], eventId: "e1", preview: "收到" }),
      makeEntry({ kind: "external", from: external, to: [COORD], eventId: "e2" }),
      makeEntry({ kind: "reply", from: COORD, to: [{ kind: "external", source: "feishu" }], eventId: "lost", preview: "孤儿" }),
    ];
    const events = buildEvents(makeModel({ detail, messages: ready(entries) }));
    const externals = byType(events, "external") as Extract<SpaceEvent, { type: "external" }>[];
    expect(externals).toHaveLength(2);
    expect(externals[0]?.reply?.preview).toBe("收到");
    expect(externals[1]?.reply).toBeNull();
    expect(externals.every((event) => event.involves.length === 1 && event.involves[0] === COORD_TAB)).toBe(true);
    const replies = byType(events, "reply") as Extract<SpaceEvent, { type: "reply" }>[];
    expect(replies.map((event) => event.entry.preview)).toEqual(["孤儿"]);
  });

  it("看板：任务更新（非「已派」且时间变了）多一条；通知涉及所有成员", () => {
    const events = buildEvents(makeModel({
      detail,
      board: {
        spaceId: "s", version: 4,
        tasks: [
          makeTask("T1", "fe", { status: "in-progress", note: "做了一半", createdAt: iso(100), updatedAt: iso(50) }),
          makeTask("T2", "be", { status: "assigned", createdAt: iso(100), updatedAt: iso(30) }),
        ],
        notices: [makeNotice("N1", { text: "改用 pnpm" })],
      },
    }));
    expect(byType(events, "dispatch")).toHaveLength(2);
    const boards = byType(events, "board") as Extract<SpaceEvent, { type: "board" }>[];
    expect(boards.map((event) => event.text)).toEqual(expect.arrayContaining(["T1 进行中：做了一半", "发了通知：改用 pnpm"]));
    expect(boards).toHaveLength(2);
    const notice = boards.find((event) => event.key === "notice:N1");
    expect(notice?.involves).toEqual(expect.arrayContaining([COORD_TAB, "fe", "be"]));
  });

  it("留下卡：待处理放最底下，已留下 / 已不用跟着它做完的那一轮", () => {
    const local = makeMember("loc", { local: true, joinedAt: iso(300) });
    const kept = makeMember("kept", { local: false, joinedAt: iso(300) });
    const dismissedMember = makeMember("dis", { local: true, joinedAt: iso(300) });
    const base = makeDetail([fe, local, kept, dismissedMember]);
    const record = { ...base.space, keepSuggested: ["loc"], keepDismissed: ["dis"] };
    const entries = [makeEntry({ kind: "result", from: agent("dis"), to: [COORD], outcome: "done", at: iso(20) })];
    const events = buildEvents(makeModel({
      detail: { ...base, space: record }, messages: ready(entries), everSuggestedKeep: ["kept"],
    }));
    const keeps = byType(events, "keep") as Extract<SpaceEvent, { type: "keep" }>[];
    expect(Object.fromEntries(keeps.map((event) => [event.agentId, event.state]))).toEqual({ loc: "pending", kept: "kept", dis: "dismissed" });
    expect(keeps.find((event) => event.agentId === "dis")?.at).toBe(iso(20));
  });

  it("留下卡：待处理放最底下", () => {
    const local = makeMember("loc", { local: true });
    const base = makeDetail([fe, local]);
    const events = buildEvents(makeModel({
      detail: { ...base, space: { ...base.space, keepSuggested: ["loc"] } },
      messages: ready([makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] })]),
    }));
    expect(events[events.length - 1]?.key).toBe("keep:loc");
  });

  const proposal = (id: string, status: SubscriptionProposal["status"]) => ({ id, spaceId: "s", proposedAt: iso(10), status }) as unknown as SubscriptionProposal;

  it("订阅提议：处理过的按提议时间", () => {
    const events = buildEvents(makeModel({ detail, proposals: ready([proposal("p1", "pending"), proposal("p2", "accepted" as SubscriptionProposal["status"])]) }));
    expect(events.find((event) => event.key === "proposal:p2")?.at).toBe(iso(10));
    expect(events.filter((event) => event.type === "proposal")).toHaveLength(2);
  });

  // 同上：哨兵时间排序反了。
  it("订阅提议：待处理放最底下", () => {
    const events = buildEvents(makeModel({ detail, proposals: ready([proposal("p1", "pending")]) }));
    expect(events[events.length - 1]?.key).toBe("proposal:p1");
  });

  it("按时间升序，同一时刻按 key", () => {
    const entries = [
      makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: iso(5) }),
      makeEntry({ kind: "agent", from: COORD, to: [agent("be")], at: iso(15) }),
    ];
    const events = buildEvents(makeModel({ detail, messages: ready(entries) }));
    const ats = events.map((event) => event.at);
    expect(ats).toEqual([...ats].sort());
  });

  it("消息还没读到（loading）时只有看板和加入", () => {
    const events = buildEvents(makeModel({ detail, messages: { status: "loading" } }));
    expect(events.map((event) => event.type).sort()).toEqual(["join", "join"]);
  });
});

describe("conversationEvents / feedEvents", () => {
  const detail = makeDetail([makeMember("fe"), makeMember("be")]);
  const events = buildEvents(makeModel({
    detail,
    messages: ready([
      makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }),
      makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done" }),
      makeEntry({ kind: "agent", from: agent("be"), to: [agent("fe")] }),
    ]),
    board: { spaceId: "s", version: 1, notices: [], tasks: [makeTask("T1", "be")] },
    everSuggestedKeep: ["fe"],
  }));

  it("协调 Agent 的对话看得到所有涉及它的信、结果、派活、加入；看不到只发生在成员之间的信", () => {
    const types = conversationEvents(events, COORD_TAB).map((event) => event.type);
    expect(types).toContain("result");
    expect(types).toContain("dispatch");
    expect(types).toContain("join");
    expect(conversationEvents(events, COORD_TAB).some((event) => event.type === "mail" && !event.involves.includes(COORD_TAB))).toBe(false);
  });

  it("成员的对话只看信、派活、看板，且涉及自己", () => {
    const fe = conversationEvents(events, "fe");
    expect(fe.every((event) => ["mail", "dispatch", "board"].includes(event.type) && event.involves.includes("fe"))).toBe(true);
    expect(fe.filter((event) => event.type === "mail")).toHaveLength(2);
    expect(conversationEvents(events, "be").map((event) => event.type).sort()).toEqual(["dispatch", "mail"]);
  });

  it("动态面板不含留下卡和提议；有过滤时只留涉及这些标签的", () => {
    expect(feedEvents(events, new Set()).some((event) => event.type === "keep" || event.type === "proposal")).toBe(false);
    const only = feedEvents(events, new Set(["be"]));
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((event) => event.involves.includes("be"))).toBe(true);
  });
});

describe("waitedText", () => {
  const ago = (minutes: number) => NOW - minutes * 60_000;
  it("不到 1 分钟 / N 分钟 / N 小时 / N 小时 M 分钟", () => {
    expect(waitedText(NOW - 30_000, NOW)).toBe("不到 1 分钟");
    expect(waitedText(ago(3), NOW)).toBe("3 分钟");
    expect(waitedText(ago(59), NOW)).toBe("59 分钟");
    expect(waitedText(ago(60), NOW)).toBe("1 小时");
    expect(waitedText(ago(65), NOW)).toBe("1 小时 5 分钟");
    expect(waitedText(ago(180), NOW)).toBe("3 小时");
  });

  it("时钟偏差（起点在未来）不出负数", () => {
    expect(waitedText(NOW + 5 * 60_000, NOW)).toBe("不到 1 分钟");
  });
});
