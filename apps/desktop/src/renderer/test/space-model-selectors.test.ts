import { describe, expect, it } from "vitest";
import type { BoardTask, SpaceMessageIndexEntry, SubscriptionProposal } from "@actspace/shared";
import {
  COORD_TAB, GROUP_ORDER, buildEvents, conversationEvents, feedEvents, groupMembers, partyKey, pillCounts, resolveParty,
  tabDot, tabInfo, tabKeyOfSession, dispatchMailLinks, type SpaceEvent,
} from "../components/space/model/space-selectors";
import { COORD, USER, agent, iso, makeDetail, makeEntry, makeMember, makeModel, makeNotice, makeTask, ready } from "./space-panel-fixtures";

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

  it("等你决定、出错、运行中、有结果、已停下、空闲、停住", () => {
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
  it("胶囊人数与成员组一致，协调 Agent、已停下、停住、等你决定不计入，0 不显示", () => {
    const detail = makeDetail(
      [makeMember("a", { status: "working" }), makeMember("b", { status: "stopped" }), makeMember("c", { status: "halted" }), makeMember("d", { status: "awaiting-decision" })],
      "active", "working",
    );
    expect(pillCounts(detail)).toEqual([{ status: "working", count: 1 }]);
    expect(pillCounts(makeDetail([], "active", "error"))).toEqual([]);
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

  it("外部来源的名字就是来源 id（定时写进来的 schedule）：用来源显示名", () => {
    const label = (source: string) => (source === "schedule" ? "定时" : undefined);
    expect(resolveParty(detail, { kind: "external", source: "schedule", name: "schedule" }, label)).toMatchObject({ name: "定时" });
    expect(resolveParty(detail, { kind: "external", source: "schedule" }, label)).toMatchObject({ name: "定时" });
    expect(resolveParty(detail, { kind: "external", source: "feishu", name: "小王" }, label)).toMatchObject({ name: "小王" });
  });

  it("名字是平台内部的用户 id（早期飞书记录存的 open_id）：不露出来，用兜底名", () => {
    const label = (source: string) => (source === "feishu" ? "飞书" : undefined);
    expect(resolveParty(detail, { kind: "external", source: "feishu", name: "ou_78ac4b9e15c6f03ec924a4d6b6febc" }, label)).toMatchObject({ name: "飞书" });
    expect(resolveParty(detail, { kind: "external", source: "feishu", name: "飞书 Agent" }, label)).toMatchObject({ name: "飞书 Agent" });
    expect(resolveParty(detail, { kind: "external", source: "feishu", name: "ou_" }, label)).toMatchObject({ name: "ou_" });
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

describe("buildEvents：任务树", () => {
  const detail = makeDetail([makeMember("fe"), makeMember("be")]);
  const planned = (id: string, parent?: string, over: Partial<BoardTask> = {}): BoardTask => {
    const { assignee: _assignee, ...task } = makeTask(id, "", { status: "planned", planSeq: 4, createdAt: iso(50), updatedAt: iso(50), ...(parent ? { parent } : {}), ...over });
    return over.assignee ? { ...task, assignee: over.assignee } : task;
  };
  const tasks = [
    planned("T1"),
    planned("T2", "T1", { assignee: "fe", status: "in-progress", assignedAt: iso(40), updatedAt: iso(20), note: "做了一半" }),
    planned("T3", "T1"),
    planned("T4", undefined, { planSeq: 9, createdAt: iso(10), updatedAt: iso(10) }),
    makeTask("T5", "be", { createdAt: iso(45), updatedAt: iso(45) }),
  ];
  const events = buildEvents(makeModel({ detail, board: { spaceId: "s", version: 9, notices: [], tasks } }));

  it("一次计划记下的一批任务算一行，带条数和第一条的编号；各批分开", () => {
    expect(events.filter((event) => event.type === "plan")).toEqual([
      { key: "plan:4", at: iso(50), involves: [COORD_TAB], type: "plan", count: 3, taskId: "T1" },
      { key: "plan:9", at: iso(10), involves: [COORD_TAB], type: "plan", count: 1, taskId: "T4" },
    ]);
  });

  it("没派人的任务不出派活行；计划之后才派的，派活行排在派出去的时间", () => {
    expect(events.filter((event) => event.type === "dispatch").map((event) => [event.key, event.at])).toEqual([["task:T5", iso(45)], ["task:T2", iso(40)]]);
    expect(events.filter((event) => event.type === "board").map((event) => event.key)).toEqual(["task-update:T2"]);
  });

  it("计划那一行只在动态里，协调 Agent 和成员的对话里都不画", () => {
    expect(feedEvents(events, new Set()).some((event) => event.type === "plan")).toBe(true);
    expect(conversationEvents(events, COORD_TAB).some((event) => event.type === "plan")).toBe(false);
    expect(conversationEvents(events, "fe").some((event) => event.type === "plan")).toBe(false);
  });
});

describe("dispatchMailLinks / 派活自动发的信", () => {
  const detail = makeDetail([makeMember("fe"), makeMember("be")]);
  const eventsOf = (messages: SpaceMessageIndexEntry[], tasks: BoardTask[]) =>
    buildEvents(makeModel({ detail, messages: ready(messages), board: { spaceId: "s", version: 1, notices: [], tasks } }));
  const mailKey = (entry: SpaceMessageIndexEntry) => `msg:${entry.id}`;

  it("新流水：信带 taskId，对上看板里的任务就是派活的信", () => {
    const mail = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], taskId: "T1" });
    const events = eventsOf([mail], [makeTask("T1", "fe")]);
    expect(dispatchMailLinks(events).get(mailKey(mail))).toBe("T1");
  });

  it("taskId 对不上看板里的任务时，这封信照常当一封信", () => {
    const mail = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], taskId: "T9" });
    expect(dispatchMailLinks(eventsOf([mail], [makeTask("T1", "fe")])).size).toBe(0);
  });

  it("旧流水：协调 Agent 发给负责人、任务创建后 5 秒内的那一封", () => {
    const created = Date.parse(iso(120));
    const at = (ms: number) => new Date(created + ms).toISOString();
    const inside = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: at(3_000) });
    const late = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: at(6_000) });
    const early = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: at(-1_000) });
    const wrongOwner = makeEntry({ kind: "agent", from: COORD, to: [agent("be")], at: at(2_000) });
    const fromMember = makeEntry({ kind: "agent", from: agent("fe"), to: [agent("fe")], at: at(2_000) });
    const links = dispatchMailLinks(eventsOf([early, inside, wrongOwner, fromMember, late], [makeTask("T1", "fe")]));
    expect([...links.entries()]).toEqual([[mailKey(inside), "T1"]]);
  });

  it("旧流水：窗口内有几封也只认最早的一封；带 taskId 的信不再被旧规则重复认领", () => {
    const created = Date.parse(iso(120));
    const at = (ms: number) => new Date(created + ms).toISOString();
    const first = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: at(1_000) });
    const second = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: at(2_000) });
    expect([...dispatchMailLinks(eventsOf([first, second], [makeTask("T1", "fe")])).keys()]).toEqual([mailKey(first)]);
    const tagged = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: at(3_000), taskId: "T1" });
    const links = dispatchMailLinks(eventsOf([first, tagged], [makeTask("T1", "fe")]));
    expect([...links.keys()]).toEqual([mailKey(tagged)]);
  });

  it("任务换过人：发给现在负责人的那封并进派活行，发给前一个人的照常当一封信", () => {
    const first = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], taskId: "T1" });
    const second = makeEntry({ kind: "agent", from: COORD, to: [agent("be")], taskId: "T1" });
    const links = dispatchMailLinks(eventsOf([first, second], [makeTask("T1", "be", { assignedAt: iso(30) })]));
    expect([...links.entries()]).toEqual([[mailKey(second), "T1"]]);
  });

  it("没有任务或没有信时是空", () => {
    expect(dispatchMailLinks(eventsOf([], [makeTask("T1", "fe")])).size).toBe(0);
    expect(dispatchMailLinks(eventsOf([makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] })], [])).size).toBe(0);
  });
});

describe("conversationEvents 过滤规则（消息流收敛）", () => {
  const detail = makeDetail([makeMember("fe"), makeMember("be")]);
  const created = Date.parse(iso(120));
  const dispatchMail = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], taskId: "T1", at: new Date(created + 1_000).toISOString() });
  const plainMail = makeEntry({ kind: "agent", from: agent("fe"), to: [COORD] });
  const remind = makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "approval-wait" });
  const board = { spaceId: "s", version: 1, notices: [makeNotice("N1")], tasks: [makeTask("T1", "fe", { status: "done", updatedAt: iso(30) })] };
  const events = buildEvents(makeModel({
    detail,
    messages: ready([dispatchMail, plainMail, remind]),
    board,
    everSuggestedKeep: ["fe"],
    proposals: ready([
      { id: "p1", source: "feishu", reason: "r", status: "pending", proposedAt: iso(10) },
      { id: "p2", source: "feishu", reason: "r", status: "approved", proposedAt: iso(20) },
    ] as unknown as SubscriptionProposal[]),
  }));
  const keys = (tab: string) => conversationEvents(events, tab).map((event) => event.key);

  it("协调 Agent 标签：派活的信合进派活行；提醒不画（remind 仍在动态里）；只画待处理的提议", () => {
    const coord = conversationEvents(events, COORD_TAB);
    expect(coord.some((event) => event.key === `msg:${dispatchMail.id}`)).toBe(false);
    expect(coord.some((event) => event.type === "dispatch" && event.task.id === "T1")).toBe(true);
    expect(coord.some((event) => event.key === `msg:${plainMail.id}`)).toBe(true);
    expect(coord.filter((event) => event.type === "proposal").map((event) => (event.type === "proposal" ? event.proposal.id : ""))).toEqual(["p1"]);
    expect(coord.some((event) => event.type === "remind")).toBe(false);
    expect(events.some((event) => event.type === "remind")).toBe(true);
  });

  it("协调 Agent 标签：看板通知谁发的都画；挂任务的更新不画", () => {
    const coord = conversationEvents(events, COORD_TAB);
    expect(coord.filter((event) => event.type === "board").map((event) => event.key)).toEqual(["notice:N1"]);
  });

  it("协调 Agent 标签：「留下」只画待处理的", () => {
    const withKept = buildEvents(makeModel({ detail, messages: ready([]), everSuggestedKeep: ["fe", "be"], board }));
    const states = (tab: string) => conversationEvents(withKept, tab).filter((event) => event.type === "keep").map((event) => (event.type === "keep" ? event.state : ""));
    expect(states(COORD_TAB).every((state) => state === "pending")).toBe(true);
  });

  it("成员标签：不画派活的信、看板任务更新；留看板通知、派活和别的信", () => {
    const fe = conversationEvents(events, "fe");
    expect(fe.some((event) => event.key === `msg:${dispatchMail.id}`)).toBe(false);
    expect(fe.some((event) => event.type === "board" && event.task !== null)).toBe(false);
    expect(fe.some((event) => event.type === "dispatch")).toBe(true);
    expect(keys("fe")).toContain(`msg:${plainMail.id}`);
  });

  it("成员标签：看板通知（没有任务的 board 事件）照旧画", () => {
    const board2 = buildEvents(makeModel({ detail, messages: ready([]), board }));
    expect(conversationEvents(board2, "fe").some((event) => event.type === "board" && event.task === null)).toBe(true);
  });
});
