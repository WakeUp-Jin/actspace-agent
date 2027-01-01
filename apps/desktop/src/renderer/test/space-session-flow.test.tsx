import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceMessageIndexEntry } from "@actspace/shared";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { createSessionLocalStore } from "../session/session-local-store";
import { createTaskQueueStore } from "../session/task-queue";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { agent, COORD, makeDetail, makeEntry, makeMember, makeModel, ready, SPACE_ID } from "./space-panel-fixtures";

// 会话视图整条数据链：运行反馈只看当前标签自己；定位要等内容读好、收起的先展开；流式时历史不重画。

type Transcript = { sessionRecord: unknown; live: { isStreaming: boolean; isAborting: boolean; runId: string | null; blocks: unknown[] }; messages: unknown[] };
const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  mode: "balanced" as "balanced" | "detailed",
  transcript: null as unknown as Transcript,
  listeners: new Set<() => void>(),
  renders: new Map<string, number>(),
}));
const counted = (key: string) => h.renders.set(key, (h.renders.get(key) ?? 0) + 1);
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => ({ retry: vi.fn() }),
  spaceStoreOf: () => ({ getState: () => h.model, subscribe: () => () => undefined }),
}));
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  SessionProjectionScope: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOptionalSessionProjection: () => null,
}));
vi.mock("../session/use-session-transcript", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSessionTranscript: () => {
      const value = useSyncExternalStore((listener) => { h.listeners.add(listener); return () => h.listeners.delete(listener); }, () => h.transcript);
      return { ...value, historyBefore: null, isCompacting: false };
    },
  };
});
vi.mock("../components/conversation/display-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/conversation/display-settings")>()),
  useSpaceMessageFlow: () => h.mode,
}));
vi.mock("../components/turn-tail/TurnTail", () => ({ TurnTail: ({ turnId }: { turnId: string }) => { counted(`tail:${turnId}`); return null; } }));
vi.mock("../components/conversation/TurnActions", () => ({ TurnActions: () => null }));
// 数渲染次数：这几个替身不做 memo，上层重画到它就会计数。
vi.mock("../components/messages/AssistantReply", () => ({
  AssistantReply: ({ message }: { message: { content: string } }) => { counted(`reply:${message.content.slice(0, 4)}`); return <p>{message.content}</p>; },
}));
vi.mock("../components/messages/ToolLogLine", async (importOriginal) => {
  const { ToolLogLine } = await importOriginal<typeof import("../components/messages/ToolLogLine")>();
  return {
    ToolLogLine: (props: React.ComponentProps<typeof ToolLogLine>) => {
      counted(`tool:${props.message.id}`);
      return <ToolLogLine {...props} />;
    },
  };
});
vi.mock("../components/conversation/TurnView", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/conversation/TurnView")>()),
  TurnPrompt: ({ turn }: { turn: { id: string } }) => { counted(`prompt:${turn.id}`); return <p>{turn.id}</p>; },
}));
vi.mock("../components/space/session/use-space-openers", () => {
  const openers = { openAttachment: () => undefined, openSubagent: () => undefined, openReadFile: () => undefined, openWorkspaceFile: () => undefined };
  return { useSpaceOpeners: () => openers };
});
vi.mock("../components/space/session/SpaceDock", () => ({ SpaceDock: () => null }));
vi.mock("../components/space/session/MemberHeader", () => ({ MemberHeader: () => null, WorktreeLine: () => null }));
vi.mock("../components/space/session/SpaceFileScope", () => ({ SpaceFileScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/right-panel/side-chat/side-chat-runtime")>()),
  useSideChatRuntime: () => ({
    localStore: createSessionLocalStore(),
    queue: { tasks: createTaskQueueStore(), command: vi.fn(), refresh: vi.fn(), onCommandFailed: vi.fn() },
    sessionStore: {},
    retain: () => () => undefined,
    markRead: vi.fn(),
  }),
}));

const mail = (id: string): SpaceMessageIndexEntry => makeEntry({ id, kind: "agent", from: agent("fe"), to: [COORD], preview: `内容 ${id}` });
const view = () => render(<SpaceSessionView spaceId={SPACE_ID} tabKey={COORD_TAB} />);

function setup(coordinator: "idle" | "working" | "awaiting-decision", member: "idle" | "working", messages: readonly SpaceMessageIndexEntry[] = [mail("m1")]) {
  const detail = makeDetail([makeMember("fe", { status: member })], "active", coordinator);
  h.model = makeModel({ detail, messages: ready(messages) });
}

const record = { meta: {}, messageBlocks: [] };
const idle = { isStreaming: false, isAborting: false, runId: null, blocks: [] };
const show = (value: Partial<Transcript>) => {
  h.transcript = { sessionRecord: record, live: idle, messages: [], ...value };
  h.listeners.forEach((listener) => { listener(); });
};
const frame = () => act(async () => { await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null))); });

beforeEach(() => {
  viewStore.reset();
  h.mode = "balanced";
  h.renders.clear();
  show({});
});
afterEach(() => cleanup());

describe("运行反馈", () => {
  const user = { kind: "user", id: "u", content: "修复标题" };
  const search = { kind: "grep", id: "g", pattern: "标题", status: "running" };
  const read = { kind: "read", id: "r", filePath: "TitleBar.tsx", status: "running" };
  const stream = (...steps: object[]) => {
    const blocks = [user, ...steps].map((step) => ({ createdAt: "2026-12-20T02:00:00.000Z", runId: "run", ...step }));
    act(() => show({ live: { ...idle, isStreaming: true, runId: "run", blocks }, messages: blocks }));
  };
  const sweeps = () => Array.from(document.querySelectorAll(".tool-log-shimmer"), (node) => node.getAttribute("data-shimmer-text"));

  it("单行搜索、折叠摘要和展开后的当前步骤之间交接扫光", () => {
    setup("working", "idle", []);
    stream(search);
    view();
    expect(sweeps()).toEqual(["正在搜索 标题"]);
    stream(search, read);
    expect(sweeps()).toEqual(["读取 1 个文件，搜索 1 次"]);
    const toggle = screen.getByRole("button", { name: /读取 1 个文件/ });
    fireEvent.click(toggle);
    expect(sweeps()).toEqual(["正在读取 TitleBar.tsx"]);
    fireEvent.click(toggle);
    expect(sweeps()).toEqual(["读取 1 个文件，搜索 1 次"]);
  });

  it("命令整行扫光，等待时回到思考中，正文输出和停止时不扫光", () => {
    setup("working", "idle", []);
    const bash = { kind: "bash", id: "b", status: "running", command: "pnpm test" };
    stream(bash);
    view();
    expect(sweeps()).toEqual(["正在运行 pnpm test"]);
    fireEvent.click(screen.getByRole("button", { name: /pnpm test/ }));
    stream({ ...bash, status: "success" }, { kind: "status", id: "run:model-wait", content: "等待" });
    expect(sweeps()).toEqual(["思考中…"]);
    expect(screen.getByRole("button", { name: /pnpm test/ })).toHaveAttribute("aria-expanded", "true");
    stream({ kind: "assistant", id: "a", content: "已修复" });
    expect(sweeps()).toEqual([]);
    stream(read);
    act(() => show({ ...h.transcript, live: { ...h.transcript.live, isAborting: true } }));
    expect(sweeps()).toEqual([]);
  });

  it("标签在等审批时，即使还收到运行中的步骤，也不扫光", () => {
    setup("awaiting-decision", "idle", []);
    stream(read);
    view();
    expect(sweeps()).toEqual([]);
  });

  it("详细模式只扫最后一个前台步骤，完成后回到尚未结束的搜索", () => {
    h.mode = "detailed";
    setup("working", "idle", []);
    stream(search, read);
    view();
    expect(sweeps()).toEqual(["正在读取 TitleBar.tsx"]);
    stream(search, { ...read, status: "completed" });
    expect(sweeps()).toEqual(["正在搜索 标题"]);
  });

  it("均衡模式隐藏汇报后的收尾文字时，等待提示仍然可见", () => {
    setup("working", "idle", []);
    stream(
      { kind: "tool", id: "report", toolName: "report_to_user", title: "汇报", content: "", status: "completed", space: { tool: "report_to_user", text: "已修改样式" } },
      { kind: "assistant", id: "closing", content: "我再检查一遍。" },
    );
    view();
    expect(sweeps()).toEqual(["思考中…"]);
  });

  it("当前标签的 Agent 在运行时显示", () => {
    setup("working", "idle");
    view();
    expect(document.querySelector("[data-running-tail]")).toHaveTextContent(/^思考中…$/);
  });

  it("协调 Agent 停下后，别的成员在跑也不显示", () => {
    setup("idle", "working");
    view();
    expect(document.querySelector("[data-running-tail]")).toBeNull();
  });
});

describe("定位", () => {
  it("目标在收起的行里：展开后滚过去", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    // 加入行在后面，前面 4 条来往整段收起。
    setup("idle", "idle", ["m1", "m2", "m3", "m4"].map(mail));
    h.model = makeModel({ detail: makeDetail([makeMember("fe", { joinedAt: "9999-01-01T00:00:00.000Z" })]), messages: h.model.messages });
    view();
    expect(document.querySelector("[data-fold]")).not.toBeNull();
    expect(document.querySelector('[data-event-key="msg:m1"]')).toBeNull();
    act(() => viewActions.highlightMessage(SPACE_ID, "msg:m1"));
    await frame();
    expect(document.querySelector('[data-event-key="msg:m1"]')).not.toBeNull();
    expect(scroll).toHaveBeenCalled();
    expect(screen.getByRole("button", { expanded: true })).toBeInTheDocument();
  });

  it.each(["balanced", "detailed"] as const)("刚打开的标签还没读完：等读好再定位（%s）", async (mode) => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    h.mode = mode;
    setup("idle", "idle", ["m1", "m2", "m3", "m4"].map(mail));
    h.model = makeModel({ detail: makeDetail([makeMember("fe", { joinedAt: "9999-01-01T00:00:00.000Z" })]), messages: h.model.messages });
    show({ sessionRecord: null });
    viewActions.highlightMessage(SPACE_ID, "msg:m1");
    view();
    await frame();
    expect(viewStore.getState().spaces[SPACE_ID]?.highlight).not.toBeNull();
    act(() => show({}));
    await frame();
    expect(document.querySelector('[data-event-key="msg:m1"]')).not.toBeNull();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("目标在没挂载的那一段：先挂上再滚过去", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    h.mode = "detailed";
    setup("idle", "idle");
    h.model = makeModel({ detail: makeDetail([makeMember("fe", { joinedAt: "9999-01-01T00:00:00.000Z" })]), messages: h.model.messages });
    // 信在最前面，后面 8 轮对话：打开时只挂末尾 3 轮。
    const later = new Date(Date.now() + 60_000).toISOString();
    show({ messages: Array.from({ length: 8 }, (_, index) => [{ kind: "user", id: `u${index}`, content: "问", createdAt: later }, { kind: "assistant", id: `a${index}`, content: `答 ${index}`, createdAt: later }]).flat() });
    view();
    expect(document.body).not.toHaveTextContent("答 0");
    expect(document.querySelector('[data-event-key="msg:m1"]')).toBeNull();
    act(() => viewActions.highlightMessage(SPACE_ID, "msg:m1"));
    await frame();
    await frame();
    expect(document.querySelector('[data-event-key="msg:m1"]')).not.toBeNull();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(document.body).toHaveTextContent("答 0");
  });

  it("读好了还是找不到：清掉高亮", async () => {
    setup("idle", "idle");
    view();
    act(() => viewActions.highlightMessage(SPACE_ID, "msg:没有"));
    await frame();
    expect(viewStore.getState().spaces[SPACE_ID]?.highlight).toBeNull();
  });
});

describe("流式", () => {
  const at = (second: number) => new Date(Date.parse("2026-12-20T02:00:00.000Z") + second * 1000).toISOString();
  const tool = (id: string, createdAt: string) => ({ kind: "tool", id, toolName: "some_tool", title: id, content: "", status: "completed", createdAt, runId: "run_2" });
  const history = [
    { kind: "user", id: "u1", content: "第一问", createdAt: at(0), runId: "run_1", sourceSeq: 1 },
    { ...tool("t_old", at(1)), runId: "run_1", sourceSeq: 2 },
    { kind: "assistant", id: "a_old", content: "旧的回复内容", createdAt: at(2), runId: "run_1", sourceSeq: 3 },
  ];
  // 正在运行的那一轮：live 块每一帧都是新对象，`createdAt` 也是新的。
  const frameOf = (second: number, text: string) => {
    const now = at(second);
    const blocks = [
      { kind: "user", id: "u2", content: "第二问", createdAt: at(10), runId: "run_2" },
      tool("t_done", now),
      { kind: "tool", id: "r_done", toolName: "report_to_user", title: "汇报", content: "", status: "completed", createdAt: now, runId: "run_2", space: { tool: "report_to_user", text: "写完的汇报内容" } },
      tool("t_next", now),
      { kind: "assistant", id: "a_live", content: text, createdAt: now, runId: "run_2" },
    ];
    return { live: { isStreaming: true, isAborting: false, runId: "run_2", blocks }, messages: [...history, ...blocks] };
  };

  it("追加文字时，历史和没变的条目都不重画", () => {
    // 「详细」不收起，正在写的那段也看得见。
    h.mode = "detailed";
    setup("working", "idle");
    show(frameOf(20, "正在写"));
    view();
    const before = new Map(h.renders);
    expect([...before.keys()]).toEqual(expect.arrayContaining(["prompt:u1", "tool:t_old", "reply:旧的回复", "tool:t_done", "reply:写完的汇"]));
    act(() => show(frameOf(21, "正在写的这一段又长了")));
    act(() => show(frameOf(22, "正在写的这一段又长了一些")));
    expect(document.body).toHaveTextContent("又长了一些");
    for (const key of ["prompt:u1", "tool:t_old", "reply:旧的回复", "prompt:u2", "tool:t_done", "reply:写完的汇", "tool:t_next"]) {
      expect([key, h.renders.get(key)]).toEqual([key, before.get(key)]);
    }
  });

  it("成员还在跑的一轮步骤很多：全部平铺，再来新的步骤时已有的行不重画", () => {
    setup("idle", "working");
    const steps = Array.from({ length: 240 }, (_, index) => tool(`s${index}`, at(11 + index)));
    const running = (count: number) => {
      const blocks = [{ kind: "user", id: "u2", content: "第二问", createdAt: at(10), runId: "run_2" }, ...steps.slice(0, count)];
      return { live: { isStreaming: true, isAborting: false, runId: "run_2", blocks }, messages: blocks };
    };
    show(running(40));
    render(<SpaceSessionView spaceId={SPACE_ID} tabKey="fe" />);
    const drawn = () => [...h.renders.keys()].filter((key) => key.startsWith("tool:s"));
    expect(drawn()).toEqual(Array.from({ length: 40 }, (_, index) => `tool:s${index}`));
    expect(screen.queryByRole("button", { name: /^更早的/ })).not.toBeInTheDocument();
    h.renders.clear();
    act(() => show(running(240)));
    expect(drawn()).toEqual(Array.from({ length: 200 }, (_, index) => `tool:s${40 + index}`));
  });
});
