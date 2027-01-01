import { describe, expect, it } from "vitest";
import type { BoardTask, MessageBlock, SpaceMessageIndexEntry, SpaceParty } from "@actspace/shared";
import { groupMessagesIntoTurns } from "../components/conversation/turns";
import type { SpaceEvent } from "../components/space/model/space-selectors";
import {
  DIVIDER_GAP_MS, EMPTY_STABLE, MOUNT_CHARS, REVEAL_ITEMS, REVEAL_TURNS, TAIL_ITEMS, TAIL_TURNS, buildStream, buildTurnEntries, dividerText, earlierStart, eventItems, locateEvent,
  matchSpaceTools, mountedFrom, processSummary, stableMessages, tailStart, topLevelKey,
  type TrafficItem, type TurnCache, type ViewItem,
} from "../components/space/session/space-timeline";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const COORD: SpaceParty = { kind: "coordinator" };
const FE: SpaceParty = { kind: "agent", agentId: "fe" };
const BE: SpaceParty = { kind: "agent", agentId: "be" };
const NAMES: Record<string, string> = { coordinator: "协调 Agent", fe: "前端", be: "后端" };

const user = (id: string, s: number): MessageBlock => ({ kind: "user", id, content: "做吧", createdAt: at(s) });
const say = (id: string, s: number, content = "话"): MessageBlock => ({ kind: "assistant", id, content, createdAt: at(s) });
const think = (id: string, s: number): MessageBlock => ({ kind: "thinking", id, content: "想", createdAt: at(s) }) as MessageBlock;
const bash = (id: string, s: number): MessageBlock => ({ kind: "bash", id, command: "ls", status: "completed", createdAt: at(s) }) as unknown as MessageBlock;
const read = (id: string, s: number): MessageBlock => ({ kind: "read", id, filePath: "a", createdAt: at(s) }) as unknown as MessageBlock;
const tool = (id: string, s: number, space?: Record<string, string>, extra: Record<string, unknown> = {}): MessageBlock =>
  ({ kind: "tool", id, title: "工具", content: "", createdAt: at(s), ...(space ? { space } : {}), ...extra }) as unknown as MessageBlock;
const report = (id: string, s: number, text = "汇报") => tool(id, s, { tool: "report_to_user", text });

const entry = (id: string, s: number, extra: Partial<SpaceMessageIndexEntry> = {}): SpaceMessageIndexEntry =>
  ({ seq: 1, id, at: at(s), kind: "agent", from: FE, to: [COORD], preview: "内容", ...extra });
const mail = (id: string, s: number, extra: Partial<SpaceMessageIndexEntry> = {}): SpaceEvent =>
  ({ key: `msg:${id}`, at: at(s), involves: [], type: "mail", entry: entry(id, s, extra) });
const out = (id: string, s: number, extra: Partial<SpaceMessageIndexEntry> = {}) => mail(id, s, { from: COORD, to: [FE], ...extra });
const task = (id: string, s: number, assignee = "fe"): SpaceEvent =>
  ({ key: `task:${id}`, at: at(s), involves: [], type: "dispatch", task: { id, title: `任务${id}`, assignee } as BoardTask & { assignee: string } });
const join = (id: string, s: number): SpaceEvent => ({ key: `join:${id}`, at: at(s), involves: [], type: "join", member: { agentId: id, name: NAMES[id] } as never });
const keep = (): SpaceEvent => ({ key: "keep:fe", at: "9999-12-31T23:59:59.999Z", involves: [], type: "keep", agentId: "fe", state: "pending" });

type Options = { tab?: string; mode?: "balanced" | "detailed"; active?: boolean; previous?: TurnCache; unsent?: (item: TrafficItem) => boolean };
function build(messages: MessageBlock[], events: SpaceEvent[] = [], { tab = "coordinator", mode = "balanced", active = false, previous = new Map(), unsent = () => false }: Options = {}) {
  const turns = groupMessagesIntoTurns(messages, { hideSpaceNotices: true });
  const entries = buildTurnEntries(previous, turns, { activeId: active ? turns.at(-1)?.id ?? null : null, coordinator: tab === "coordinator", timeOf: (message) => message.createdAt });
  const tools = [...entries.values()].flatMap((turn) => turn.tools);
  const matches = matchSpaceTools(tools, events, tab, (key) => NAMES[key]);
  const items = buildStream({ turns: entries, events: eventItems(events, tab, new Map()), replaced: matches.replaced, coordinator: tab === "coordinator", mode, unsent });
  return { items, entries, matches };
}

const shape = (item: ViewItem): string => {
  if (item.kind === "traffic") return `traffic:${item.key}`;
  if (item.kind === "report") return `report:${item.message.content}`;
  if (item.kind === "process" || item.kind === "block") return `${item.kind}:${item.message.id}`;
  if ("items" in item) return `${item.kind}(${(item.items as readonly ViewItem[]).map(shape).join(",")})`;
  return item.kind;
};
const shapes = (items: readonly ViewItem[]) => items.filter((item) => item.kind !== "divider").map(shape);

describe("按真实时间穿插", () => {
  it("一轮内按每条的时间切开，信不沉到整轮后面", () => {
    const { items } = build([user("u", 0), bash("b1", 1), bash("b2", 30), report("r", 40)], [mail("m1", 10)], { mode: "detailed" });
    expect(shapes(items)).toEqual(["prompt", "process:b1", "traffic:msg:m1", "process:b2", "report:汇报"]);
  });

  it("外部事件的回复按回复自己的时间单独占一行", () => {
    const external: SpaceEvent = { key: "msg:x", at: at(1), involves: [], type: "external", entry: entry("x", 1, { kind: "external" }), reply: entry("p", 20, { kind: "reply" }) };
    expect(shapes(build([], [external, mail("m", 10)]).items)).toEqual(["traffic:msg:x", "traffic:msg:m", "traffic:msg:p"]);
  });

  it("历史轮次沿用原对象，只重算变化的那轮", () => {
    const first = [user("u1", 0), report("r1", 1), user("u2", 10), say("a", 11, "在写")];
    const before = build(first, [], { active: true });
    const after = build([...first.slice(0, 3), say("a", 11, "正在写")], [], { active: true, previous: before.entries });
    const [h1, l1] = [...before.entries.values()];
    const [h2, l2] = [...after.entries.values()];
    expect(h2).toBe(h1);
    expect(l2).not.toBe(l1);
  });
});

describe("汇报", () => {
  it("协调 Agent 读到来信后继续用工具，同一轮里已经写完的回复仍在折叠外", () => {
    const answer = { ...say("a", 5, "分工方案"), stopReason: "stop" as const };
    const head = [user("u", 0), read("file", 1), answer];
    const events = [mail("1", 2), out("2", 3), mail("3", 4), mail("4", 6), mail("5", 7), mail("6", 8)];
    const start = build(head, events.slice(0, 3), { active: true });
    const more = [...head, { ...say("aside", 9, "更新看板"), stopReason: "toolUse" as const }, tool("t", 10)];
    const running = build(more, events, { active: true, previous: start.entries });
    const done = [...more, { ...say("b", 11, "任务已暂停"), stopReason: "stop" as const }];
    const settled = build(done, events, { previous: running.entries });
    for (const state of [start, running, settled, build(done, events), build(done, events, { mode: "detailed" })]) {
      expect(shapes(state.items)).toContain("report:分工方案");
      expect(state.items.filter(item => item.kind === "report" && item.message.id === "a")).toHaveLength(1);
    }
    expect(start.items.at(-1)).toMatchObject({ kind: "report", writing: false });
    expect(shapes(settled.items)).toEqual([
      "prompt", "fold(process:file,traffic:msg:1,traffic:msg:2,traffic:msg:3)", "report:分工方案",
      "fold(traffic:msg:4,traffic:msg:5,traffic:msg:6,process:aside,process:t)", "report:任务已暂停",
    ]);
    expect(settled.items.filter(item => item.kind === "report")).toMatchObject([{ last: false, tail: false }, { last: true, tail: true }]);
    expect(shapes(build(done, [], { tab: "fe", mode: "detailed" }).items)).toContain("process:a");
    expect(shapes(build([report("r", 1), answer, tool("t", 10)], [], { mode: "detailed" }).items)).toContain("process:a");
  });

  it("同轮末尾只有工具旁白时不把它提成汇报", () => {
    const aside = { ...say("aside", 1), stopReason: "toolUse" as const };
    expect(shapes(build([aside, tool("t", 2)], [], { mode: "detailed" }).items)).toEqual(["process:aside", "process:t"]);
  });

  it("用过 report_to_user：多次汇报各按时间排，其他文字算过程", () => {
    const { items } = build([user("u", 0), report("r1", 1, "开始了"), say("a", 2, "旁白"), report("r2", 3, "做完了"), say("b", 4, "收尾")], [], { mode: "detailed" });
    expect(shapes(items)).toEqual(["prompt", "report:开始了", "process:a", "report:做完了", "process:b", "tail"]);
  });

  it("汇报完又用普通文字复述的不画，流式时也不闪出来；内容不同的照旧算过程", () => {
    const head = [user("u", 0), report("r", 1, "已完成：**前端** 交付 `a.png`。\n两人已核对。")];
    for (const content of ["已完成：**前端**", "已完成：**前端** 交付 `a.png`。 两人已核对。"]) {
      expect(shapes(build([...head, say("a", 2, content)], [], { active: true, mode: "detailed" }).items)).toEqual(["prompt", expect.stringMatching(/^report:/)]);
    }
    const done = build([...head, say("a", 2, "已完成：**前端** 交付 `a.png`。两人已核对。")], [], { mode: "detailed" });
    expect(done.items.at(-1)).toMatchObject({ kind: "report", last: true, tail: true });
    expect(shapes(build([...head, say("a", 2, "等两人回报。")], [], { mode: "detailed" }).items)).toContain("process:a");
  });

  it("均衡里汇报完的收尾话和思考不画，后面又动了工具就照旧；详细照画", () => {
    const head = [user("u", 0), report("r", 1)];
    const closing = [...head, think("t", 2), say("a", 3, "我已把结果汇报给用户。")];
    for (const active of [true, false]) expect(shapes(build(closing, [], { active }).items).filter((item) => item !== "tail")).toEqual(["prompt", "report:汇报"]);
    expect(shapes(build(closing, [], { mode: "detailed" }).items)).toEqual(expect.arrayContaining(["process:t", "process:a"]));
    expect(shapes(build([...closing, bash("b", 4)]).items)).toContain("process-group(process:t,process:a,process:b)");
    expect(shapes(build([user("u", 0), say("a", 1, "没用汇报工具")]).items)).toEqual(["prompt", "report:没用汇报工具"]);
  });

  it("没用过时最后一段文字兜底，即使后面还有工具；失败的汇报不算", () => {
    const failed = tool("f", 2, { tool: "report_to_user", text: "x" }, { isError: true });
    const { items } = build([user("u", 0), say("a", 1, "前"), failed, say("b", 3, "后"), bash("c", 4)], [], { mode: "detailed" });
    expect(shapes(items)).toEqual(["prompt", "process:a", "process:f", "report:后", "process:c", "tail"]);
  });

  it("流式时末尾文字先当正文，后面接了工具就收进过程", () => {
    expect(shapes(build([user("u", 0), say("a", 1, "先说")], [], { active: true, mode: "detailed" }).items)).toEqual(["prompt", "report:先说"]);
    expect(shapes(build([user("u", 0), say("a", 1, "先说"), bash("b", 2)], [], { active: true, mode: "detailed" }).items)).toEqual(["prompt", "process:a", "process:b"]);
  });

  it("后台命令通知和模型等待提示不画；只有标点的文字不画", () => {
    const notice = { kind: "background_notice", id: "n", taskKind: "bash", taskId: "t", content: "", createdAt: at(2), opensTurn: false } as unknown as MessageBlock;
    const waiting = { kind: "status", id: "model-wait", content: "正在运行", createdAt: at(3) } as unknown as MessageBlock;
    expect(shapes(build([user("u", 0), bash("b", 1), notice, say("dot", 2, "."), waiting], [], { mode: "detailed" }).items)).toEqual(["prompt", "process:b"]);
  });
});

describe("工具行和 Space 记录对应", () => {
  const sent = tool("s", 10, { tool: "message_agents", text: "开工", messageId: "m1" });

  it("成功的调用由 Space 行代表，全文来自调用；失败的保留工具行", () => {
    const ok = build([user("u", 0), sent], [out("m1", 9)], { mode: "detailed" });
    expect(shapes(ok.items)).toEqual(["prompt", "traffic:msg:m1"]);
    expect(ok.matches.texts.get("m1")).toBe("开工");
    const failed = tool("s", 10, { tool: "message_agents", text: "开工" }, { status: "failed" });
    expect(shapes(build([user("u", 0), failed], [out("m1", 9, { preview: "开工" })], { mode: "detailed" }).items)).toEqual(["prompt", "traffic:msg:m1", "process:s"]);
  });

  it("没有消息编号时按正文、收件人和时间认，一对一，不重复也不丢", () => {
    const long = "长".repeat(100);
    const call = (id: string, s: number, title: string) => tool(id, s, { tool: "message_agents", text: long }, { title });
    const preview = "长".repeat(80);
    const { items } = build([user("u", 0), call("s1", 5, "发消息给 后端"), call("s2", 6, "发消息给 前端"), call("s3", 7, "发消息给 前端")], [
      out("m1", 4, { preview, to: [FE] }), out("m2", 5, { preview, to: [BE] }),
    ], { mode: "detailed" });
    expect(shapes(items)).toEqual(["prompt", "traffic:msg:m1", "traffic:msg:m2", "process:s3"]);
  });

  it("标题里写的是成员 id、或收件人超过 3 个时同样认得出", () => {
    const call = (id: string, s: number, title: string, text: string) => tool(id, s, { tool: "message_agents", text }, { title });
    const many: SpaceParty[] = [FE, BE, { kind: "agent", agentId: "te" }, { kind: "agent", agentId: "doc" }];
    const { items } = build([user("u", 0), call("s1", 5, "发消息给 fe", "一"), call("s2", 7, "发消息给 fe、be、te 等 4 位", "二")], [
      out("m1", 4, { preview: "一" }), out("m2", 6, { preview: "二", to: many }),
    ], { mode: "detailed" });
    expect(shapes(items)).toEqual(["prompt", "traffic:msg:m1", "traffic:msg:m2"]);
  });

  it("派活、加成员、回复外部；旧会话没有 space 字段时保留工具行", () => {
    const external: SpaceEvent = { key: "msg:x", at: at(1), involves: [], type: "external", entry: entry("x", 1, { kind: "external" }), reply: entry("p", 8, { kind: "reply", eventId: "e" }) };
    const calls = [tool("j", 3, { tool: "add_member" }, { title: "添加成员 前端" }), tool("a", 5, { tool: "assign_task", taskId: "T1" }), tool("a2", 7, { tool: "assign_task" }, { title: "派活 任务T2" }), tool("p", 9, { tool: "reply_external", eventId: "e", text: "好的" })];
    const events = [external, join("fe", 2), task("T1", 4), task("T2", 6)];
    expect([...build([user("u", 0), ...calls], events).matches.replaced].map((item) => item.message.id).sort()).toEqual(["a", "a2", "j", "p"]);
    // 同一条任务派过两次（换人）：派活行只有现在这一条，由后一次调用认，前一次保留工具行。
    const twice = build([user("u", 0), tool("first", 3, { tool: "assign_task", taskId: "T1" }), tool("second", 9, { tool: "assign_task", taskId: "T1" })], [task("T1", 8, "be")]);
    expect([...twice.matches.replaced].map((item) => item.message.id)).toEqual(["second"]);
    const old = build([user("u", 0), tool("old", 5)], [task("T1", 4)], { mode: "detailed" });
    expect(shapes(old.items)).toEqual(["prompt", "dispatches(dispatch)", "process:old"]);
  });
});

describe("来往多了收成一行（均衡、协调标签）", () => {
  const mails = (...seconds: number[]) => seconds.map((s) => mail(`m${s}`, s));

  it("汇报完的一段超过 2 条就收，还没汇报的超过 3 条才收；一来一回算两条", () => {
    expect(shapes(build([user("u", 0), report("r", 9)], mails(1, 2)).items)).toEqual(["prompt", "traffic:msg:m1", "traffic:msg:m2", "report:汇报"]);
    expect(shapes(build([user("u", 0), report("r", 9)], mails(1, 2, 3)).items)).toEqual(["prompt", "fold(traffic:msg:m1,traffic:msg:m2,traffic:msg:m3)", "report:汇报"]);
    expect(shapes(build([user("u", 0), bash("b", 9)], mails(1, 2, 3), { active: true }).items)).toEqual(["prompt", "traffic:msg:m1", "traffic:msg:m2", "traffic:msg:m3", "process:b"]);
    const events = [out("o1", 1), mail("i1", 2), out("o2", 3), mail("i2", 4)];
    expect(shapes(build([user("u", 0), report("r", 9)], events).items)).toEqual(["prompt", "fold(traffic:msg:o1,traffic:msg:i1,traffic:msg:o2,traffic:msg:i2)", "report:汇报"]);
  });

  it("最后一段还没汇报时留最新 3 条和它们之后的过程；汇报出现后整段收起，键不变", () => {
    const events = mails(1, 2, 3, 4, 5);
    const open = build([user("u", 0), bash("b", 6)], events, { active: true });
    expect(shapes(open.items)).toEqual(["prompt", "fold(traffic:msg:m1,traffic:msg:m2)", "traffic:msg:m3", "traffic:msg:m4", "traffic:msg:m5", "process:b"]);
    const closed = build([user("u", 0), bash("b", 6), report("r", 7)], events);
    expect(closed.items.find((item) => item.kind === "fold")?.key).toBe(open.items.find((item) => item.kind === "fold")?.key);
    expect(shapes(closed.items)[1]).toContain("process:b");
  });

  it("轮尾不断开一段来往：汇报后面还有过程时，最后一段仍留最新 3 条", () => {
    const { items } = build([report("r", 0), bash("b", 9)], mails(1, 2, 3, 4, 5));
    expect(shapes(items)).toEqual(["report:汇报", "fold(traffic:msg:m1,traffic:msg:m2)", "traffic:msg:m3", "traffic:msg:m4", "traffic:msg:m5", "process:b", "tail"]);
  });

  it("后面只剩待处理的卡仍算没汇报；你说的话、加入、派活会断开", () => {
    expect(shapes(build([], [...mails(1, 2, 3, 4), keep()]).items)).toEqual(["fold(traffic:msg:m1)", "traffic:msg:m2", "traffic:msg:m3", "traffic:msg:m4", "card"]);
    for (const breaker of [join("fe", 3), task("T1", 3)]) {
      expect(build([], [...mails(1, 2), breaker, ...mails(4, 5)]).items.some((item) => item.kind === "fold")).toBe(false);
    }
    expect(build([user("u", 3)], mails(1, 2, 4, 5)).items.some((item) => item.kind === "fold")).toBe(false);
  });

  it("后面停着一个待批准的工具行时仍算没汇报", () => {
    const pending = tool("p", 9, undefined, { status: "pending" });
    const { items } = build([user("u", 0), pending], mails(1, 2, 3, 4, 5));
    expect(shapes(items)).toEqual(["prompt", "fold(traffic:msg:m1,traffic:msg:m2)", "traffic:msg:m3", "traffic:msg:m4", "traffic:msg:m5", "block:p"]);
  });

  it("摘要带步骤计数和成员；没发出去的单独列出；详细和成员标签不收", () => {
    const events = mails(1, 2, 3, 4);
    const messages = [bash("b1", 5), bash("b2", 6), read("f", 7), report("r", 8)];
    const fold = build(messages, events).items.find((item) => item.kind === "fold");
    expect(fold).toMatchObject({ summary: { messages: 4, process: "运行 2 条命令，读取 1 个文件", members: ["fe"] } });
    const unsent = build(messages, events, { unsent: (item) => item.key === "msg:m2" }).items.find((item) => item.kind === "fold");
    expect(unsent?.kind === "fold" && unsent.unsent.map((item) => item.key)).toEqual(["msg:m2"]);
    expect(build(messages, events, { mode: "detailed" }).items.some((item) => item.kind === "fold")).toBe(false);
    expect(build(messages, events, { tab: "fe" }).items.some((item) => item.kind === "fold")).toBe(false);
  });
});

describe("过程收起", () => {
  it("均衡协调：连续几步一行；只有一步直接写；详细平铺", () => {
    const messages = [user("u", 0), think("t", 1), bash("b", 2), report("r", 3), bash("c", 4), report("r2", 5)];
    expect(shapes(build(messages).items)).toEqual(["prompt", "process-group(process:t,process:b)", "report:汇报", "process:c", "report:汇报"]);
    expect(shapes(build(messages, [], { mode: "detailed" }).items)).toEqual(["prompt", "process:t", "process:b", "report:汇报", "process:c", "report:汇报"]);
    expect(processSummary([think("t", 0)])).toBe("");
  });

  it("成员：运行中平铺，结束收成一段（中途的来往在里面），回复和任务卡在外面", () => {
    const messages = [bash("b1", 2), bash("b2", 6), say("a", 8, "回复")];
    const events = [task("T1", 1), mail("m", 4, { from: COORD, to: [FE] })];
    expect(shapes(build(messages, events, { tab: "fe", active: true }).items)).toEqual(["task", "process:b1", "traffic:msg:m", "process:b2", "report:回复"]);
    const done = build(messages, events, { tab: "fe" }).items;
    expect(shapes(done)).toEqual(["task", "worked(process:b1,traffic:msg:m,process:b2)", "report:回复"]);
    expect(done.find((item) => item.kind === "worked")).toMatchObject({ durationMs: 6000, steps: 2 });
  });
});

describe("还在跑的一轮", () => {
  it("成员均衡：步骤再多也全部平铺，不收起", () => {
    const messages = [user("u", 0), ...Array.from({ length: 200 }, (_, index) => bash(`b${index}`, index + 1))];
    const items = build(messages, [mail("m", 3.5, { from: COORD, to: [FE] })], { tab: "fe", active: true }).items.filter((item) => item.kind !== "divider");
    expect(items.filter((item) => item.kind === "process")).toHaveLength(200);
    expect(new Set(items.map((item) => item.kind))).toEqual(new Set(["prompt", "process", "traffic"]));
    expect(locateEvent(items, "msg:m")).toEqual({ domKey: "msg:m", open: [] });
  });
});

describe("只挂末尾一段", () => {
  /** 成员标签「详细」档：每轮一句话、一步、一句回复，后面跟一封信。 */
  const rounds = (count: number, stepsEach = 1, reply = "回复") => {
    const messages: MessageBlock[] = [];
    const events: SpaceEvent[] = [];
    for (let index = 0; index < count; index += 1) {
      const base = index * 100;
      messages.push(user(`u${index}`, base));
      for (let step = 0; step < stepsEach; step += 1) messages.push(bash(`b${index}-${step}`, base + 1 + step));
      messages.push(say(`a${index}`, base + 50, reply));
      events.push(mail(`m${index}`, base + 60, { from: COORD, to: [FE] }));
    }
    return build(messages, events, { tab: "fe", mode: "detailed" }).items;
  };
  const turnsIn = (items: readonly ViewItem[]) => new Set(items.flatMap((item) => ("turnId" in item ? [item.turnId] : []))).size;

  it("打开时挂末尾 3 轮，和流有多长无关；第一块不是时间分隔", () => {
    const sizes = [10, 400].map((count) => {
      const items = rounds(count);
      const from = tailStart(items);
      expect(items[from]?.kind).not.toBe("divider");
      expect(turnsIn(items.slice(from))).toBe(TAIL_TURNS);
      return items.length - from;
    });
    expect(sizes[0]).toBe(sizes[1]);
  });

  it("一轮就有很多块时按块数封顶", () => {
    const items = rounds(4, 60);
    expect(items.length - tailStart(items)).toBeLessThanOrEqual(TAIL_ITEMS);
  });

  it("流很短时全部挂上；空的流返回 0", () => {
    expect(tailStart(rounds(2))).toBeLessThanOrEqual(1);
    expect(tailStart([])).toBe(0);
  });

  it("汇报很长时少挂几轮：文字满了 MOUNT_CHARS 就不再往前多挂一轮，至少挂一轮", () => {
    // 挂一段汇报要解析它的 Markdown，开销和字数成正比。
    const long = rounds(10, 1, "字".repeat(MOUNT_CHARS));
    const from = tailStart(long);
    expect(turnsIn(long.slice(from))).toBe(1);
    expect(turnsIn(long.slice(earlierStart(long, from), from))).toBe(1);
    // 每轮半满：两轮凑满。
    const half = rounds(10, 1, "字".repeat(MOUNT_CHARS / 2));
    const start = tailStart(half);
    expect(turnsIn(half.slice(start))).toBe(2);
    expect(turnsIn(half.slice(earlierStart(half, start), start))).toBe(2);
  });

  it("往上滚一次往前多挂 5 轮，最多 40 块；到头为止", () => {
    const items = rounds(30);
    const from = tailStart(items);
    const next = earlierStart(items, from);
    expect(turnsIn(items.slice(next, from))).toBe(REVEAL_TURNS);
    expect(from - next).toBeLessThanOrEqual(REVEAL_ITEMS);
    const long = rounds(6, 60);
    const start = tailStart(long);
    expect(start - earlierStart(long, start)).toBe(REVEAL_ITEMS);
    expect(earlierStart(items, 2)).toBe(0);
  });

  it("起点前面紧挨着的时间分隔一起挂", () => {
    const items = rounds(3);
    expect(items[0]?.kind).toBe("divider");
    expect(mountedFrom(items, 1)).toBe(0);
    expect(mountedFrom(items, 3)).toBe(3);
  });

  it("收起行里的事件定位到最外层那一块", () => {
    expect(topLevelKey({ domKey: "msg:a", open: ["fold:1", "inner"] })).toBe("fold:1");
    expect(topLevelKey({ domKey: "msg:a", open: [] })).toBe("msg:a");
  });
});

describe("时间分隔和定位", () => {
  it("第一块前面、满 30 分钟处加分隔；待处理卡不参与", () => {
    expect(DIVIDER_GAP_MS).toBe(30 * 60_000);
    const { items } = build([], [mail("a", 0), mail("b", 1799), mail("c", 3599), keep()]);
    expect(items.map((item) => item.kind)).toEqual(["divider", "traffic", "traffic", "divider", "traffic", "card"]);
  });

  it("定位到收起行里的一条：先展开它；派活信跳到派活行", () => {
    const { items } = build([report("r", 9)], mails(1, 2, 3, 4));
    const fold = items.find((item) => item.kind === "fold");
    expect(locateEvent(items, "msg:m2")).toEqual({ domKey: "msg:m2", open: [fold?.key] });
    const dispatched = build([], [task("T1", 1)]).items;
    expect(locateEvent(dispatched, "task:T1")).toEqual({ domKey: "task:T1", open: ["dispatches:task:T1"] });
    expect(locateEvent(dispatched, "msg:none")).toBeNull();
  });

  it("分隔文字：今天、昨天、日期", () => {
    const now = new Date(2026, 11, 4, 15, 30).getTime();
    expect(dividerText(new Date(2026, 11, 4, 9, 5).toISOString(), now)).toBe("今天 09:05");
    expect(dividerText(new Date(2026, 11, 3, 23, 59).toISOString(), now)).toBe("昨天 23:59");
    expect(dividerText(new Date(2026, 11, 1, 14, 0).toISOString(), now)).toBe("12月1日 14:00");
    expect(dividerText("oops", now)).toBe("");
  });

  function mails(...seconds: number[]) { return seconds.map((s) => mail(`m${s}`, s)); }
});

describe("块在两次渲染之间保持同一个 key", () => {
  // 落盘的回复、思考的 renderKey 是「这一轮里第几段」，从已加载的窗口开头数：往前补一页，已经画着的那几段序号都往后挪。
  const settled = (id: string, seq: number, index: number, content = "话"): MessageBlock =>
    ({ kind: "assistant", id, renderKey: `turn:r1:assistant:${index}`, sourceSeq: seq, content, createdAt: at(seq) }) as MessageBlock;
  const keys = (list: readonly MessageBlock[]) => list.map((message) => message.renderKey);

  it("往前补一页后，已经在的块 key 不变、对象不变；新补进来的块撞了 key 就换一个", () => {
    const first = stableMessages(EMPTY_STABLE, [settled("e5", 5, 0, "回复"), settled("e7", 7, 1, "结尾")]);
    expect(keys(first.list)).toEqual(["turn:r1:assistant:0", "turn:r1:assistant:1"]);
    // 补进这一轮更早的两段：原来的两段现在是第 2、3 段。
    const second = stableMessages(first, [settled("e1", 1, 0), settled("e3", 3, 1), settled("e5", 5, 2, "回复"), settled("e7", 7, 3, "结尾")]);
    expect(keys(second.list)).toEqual(["turn:r1:assistant:0@e1", "turn:r1:assistant:1@e3", "turn:r1:assistant:0", "turn:r1:assistant:1"]);
    expect(second.list[2]).toBe(first.list[0]);
    expect(second.list[3]).toBe(first.list[1]);
    expect(new Set(keys(second.list)).size).toBe(4);
    // 再补一页：四段都保持上一次的 key。
    const third = stableMessages(second, [settled("e0", 0, 0), settled("e1", 1, 1), settled("e3", 3, 2), settled("e5", 5, 3, "回复"), settled("e7", 7, 4, "结尾")]);
    expect(keys(third.list).slice(1)).toEqual(keys(second.list));
    expect(new Set(keys(third.list)).size).toBe(5);
    expect(third.list.slice(1)).toEqual(second.list);
    expect(third.list[3]).toBe(first.list[0]);
  });

  it("同一个位置的块换了对象（内容变了）：留给它的 key 接着用", () => {
    const first = stableMessages(EMPTY_STABLE, [settled("e5", 5, 0)]);
    const second = stableMessages(first, [settled("e1", 1, 0), settled("e5", 5, 1)]);
    const e1 = second.source[0] as MessageBlock;
    const third = stableMessages(second, [e1, settled("e5", 5, 1, "改过的话")]);
    expect(keys(third.list)).toEqual(["turn:r1:assistant:0@e1", "turn:r1:assistant:0"]);
    expect((third.list[1] as { content: string }).content).toBe("改过的话");
  });

  it("窗口开头没变时不按 id 查：输入没变的块原样返回，只比引用", () => {
    const blocks = Array.from({ length: 2000 }, (_, index) => settled(`e${index}`, index, index));
    const first = stableMessages(EMPTY_STABLE, blocks);
    let reads = 0;
    const watched = blocks.map((block) => new Proxy(block, { get(target, key, receiver) { reads += 1; return Reflect.get(target, key, receiver); } }));
    const second = stableMessages({ ...first, source: watched }, watched);
    // 每个块只读一次 `sourceSeq`，不读 id、不读 key。
    expect(reads).toBe(watched.length);
    expect(second.list).toEqual(first.list);
  });
});
