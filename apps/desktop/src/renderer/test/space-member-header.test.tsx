import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientSessionStore, selectChatSession } from "@actspace/client/sessions";
import type { SpaceDetail, SpaceMemberView } from "@actspace/shared";
import { MemberHeader } from "../components/space/session/MemberHeader";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import type { SpaceModel } from "../components/space/model/space-store";
import { viewStore } from "../components/space/model/view-store";
import { setupBridge } from "./helpers/bridge";
import { SPACE_ID, makeDetail, makeMember, makeModel } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  transcripts: new Map<string, unknown>(),
  projection: null as unknown,
  listeners: new Set<() => void>(),
}));

vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => ({ retry: vi.fn() }),
  spaceStoreOf: () => ({ getState: () => h.model, subscribe: () => () => undefined }),
}));
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  SessionProjectionScope: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOptionalSessionProjection: () => h.projection,
}));
vi.mock("../session/use-session-transcript", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSessionTranscript: (_runtime: unknown, sessionId: string) => {
      const value = useSyncExternalStore(
        (listener) => { h.listeners.add(listener); return () => h.listeners.delete(listener); },
        () => h.transcripts.get(sessionId),
      );
      if (!value) {
        return {
          sessionRecord: null,
          live: { isStreaming: false, isAborting: false, runId: null, blocks: [] },
          messages: [],
          historyBefore: null,
          isCompacting: false,
        };
      }
      return { ...(value as object), historyBefore: null, isCompacting: false };
    },
  };
});
vi.mock("../components/space/session/SpaceDock", () => ({ SpaceDock: () => null }));
vi.mock("../components/space/session/SpaceFileScope", () => ({ SpaceFileScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../components/space/session/use-space-openers", () => {
  const openers = { openAttachment: () => undefined, openSubagent: () => undefined, openReadFile: () => undefined, openWorkspaceFile: () => undefined };
  return { useSpaceOpeners: () => openers };
});
vi.mock("../components/conversation/display-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/conversation/display-settings")>()),
  useSpaceMessageFlow: () => "balanced",
}));
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (importOriginal) => {
  const [{ createSessionLocalStore }, { createTaskQueueStore }] = await Promise.all([
    import("../session/session-local-store"),
    import("../session/task-queue"),
  ]);
  const runtime = {
    localStore: createSessionLocalStore(),
    queue: { tasks: createTaskQueueStore(), command: vi.fn(), refresh: vi.fn(), onCommandFailed: vi.fn() },
    sessionStore: {},
    retain: () => () => undefined,
    markRead: vi.fn(),
  };
  return { ...(await importOriginal<typeof import("../components/right-panel/side-chat/side-chat-runtime")>()), useSideChatRuntime: () => runtime };
});

const workDirPath = () => document.querySelector("[data-member-workdir-path]");
async function findWorkDir(expected: string) {
  await waitFor(() => expect(workDirPath()?.textContent).toBe(expected));
  return workDirPath()!;
}

const transcript = (workspaceRoot: string) => ({
  sessionRecord: { meta: { workspaceRoot }, messageBlocks: [], events: [] },
  live: { isStreaming: false, isAborting: false, runId: null, blocks: [] },
  messages: [],
});

function storeProjection(workspaceRoot: string) {
  return {
    kind: "session-projection" as const, schemaVersion: 1 as const, sessionId: "ses_fe", throughJournalSeq: 0,
    snapshot: {
      kind: "session-snapshot" as const, schemaVersion: 1 as const, sessionId: "ses_fe",
      createdAt: "2026-12-31T12:00:00.000Z", updatedAt: "2026-12-31T12:00:00.000Z", workspaceRoot, throughJournalSeq: 0,
      permissionMode: "default" as const, accessState: "read-write" as const, metadata: { title: "成员", pinned: false, archived: false },
      messages: [], tools: [], pendingInbox: [], todos: [], delegations: [],
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
      activity: { turnCount: 0, completedTurnCount: 0, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } },
      lineage: null,
    },
    values: { workspaceRoot },
    activeMessageIds: [], deferredToolCalls: [],
    window: { events: [], fromSeq: 1, throughJournalSeq: 0, beforeSeq: null, turnOffset: 0, requestOffset: 0 },
  };
}

const workspaceSetEvent = (seq: number, workspaceRoot: string) => ({
  recordKind: "event" as const, seq, type: "session/workspace-set", eventVersion: 1, criticality: "ignorable" as const,
  time: "2026-12-31T12:00:01.000Z", source: { ownerPluginId: "@actspace/core" }, data: { workspaceRoot }, surface: null,
  provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null },
});

function setSpace(workDir: string | undefined, members: readonly SpaceMemberView[]): SpaceDetail {
  const base = makeDetail(members);
  const detail: SpaceDetail = { ...base, space: { ...base.space, ...(workDir === undefined ? {} : { workDir }) } };
  h.model = makeModel({ detail });
  return detail;
}

beforeEach(() => {
  setupBridge({}, "space");
  h.transcripts.clear();
  h.projection = null;
  h.listeners.clear();
  act(() => viewStore.reset());
});
afterEach(() => cleanup());

describe("成员头部的完整工作目录", () => {
  it("本机成员优先显示会话快照里的实际目录（同前缀不同末段），使用可自然断行的完整文本", async () => {
    const member = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace("/Users/example/projects/alpha", [member]);
    const view = render(<MemberHeader spaceId={SPACE_ID} member={member} sessionWorkspaceRoot="/Users/example/projects/alpha-web/packages/checkout" />);
    await act(async () => {});

    const path = await findWorkDir("/Users/example/projects/alpha-web/packages/checkout");
    expect(path).toHaveClass("min-w-16", "max-w-full", "font-medium", "text-text-muted", "[overflow-wrap:anywhere]");
    const meta = path.closest("[data-member-workdir]");
    expect(meta).not.toBeNull();
    expect(meta).not.toHaveClass("truncate");
    expect(path.parentElement).toHaveClass("flex-wrap");
    expect(path.parentElement).not.toHaveClass("truncate");
    expect(path.children.length).toBeGreaterThan(1);
    for (const segment of Array.from(path.children)) expect(segment).toHaveClass("inline-block", "max-w-full", "whitespace-pre-wrap", "align-top", "[overflow-wrap:anywhere]");
    expect(path.textContent).toBe("/Users/example/projects/alpha-web/packages/checkout");
    expect(screen.getByText("工作目录 ·")).toHaveClass("shrink-0", "whitespace-nowrap");

    view.rerender(<MemberHeader spaceId={SPACE_ID} member={member} sessionWorkspaceRoot="/Users/example/projects/alpha-api/apps/server" />);
    await act(async () => {});
    await findWorkDir("/Users/example/projects/alpha-api/apps/server");
  });

  it("成员会话页把当前会话快照的目录传给头部；切换成员和目录更新都不串会话", async () => {
    const fe = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    const be = makeMember("agt_be", { name: "后端 Agent", sessionId: "ses_be", location: "local" });
    setSpace("/Users/example/projects/shared-alpha", [fe, be]);
    h.transcripts.set("ses_fe", transcript("/Users/example/projects/shared-alpha/web"));
    h.transcripts.set("ses_be", transcript("/Users/example/projects/shared-alpha/api"));

    const view = render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    await findWorkDir("/Users/example/projects/shared-alpha/web");

    view.rerender(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_be" />);
    await findWorkDir("/Users/example/projects/shared-alpha/api");

    h.transcripts.set("ses_be", transcript("/Users/example/projects/shared-alpha/server"));
    act(() => { for (const listener of h.listeners) listener(); });
    await findWorkDir("/Users/example/projects/shared-alpha/server");
  });

  it("保留继承的 Space 目录、工作树目录和原始路径值", async () => {
    const inherited = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace("/Users/example/projects/alpha", [inherited]);
    const view = render(<MemberHeader spaceId={SPACE_ID} member={inherited} sessionWorkspaceRoot="/Users/example/projects/alpha" />);
    await act(async () => {});
    await findWorkDir("/Users/example/projects/alpha");

    const worktree = { path: "/Users/example/.actspace/worktrees/te/checkout-web", branch: "space/te", baseBranch: "main" };
    const worker = makeMember("agt_te", { name: "测试 Agent", sessionId: "ses_te", location: "local", worktree });
    setSpace("/Users/example/projects/alpha", [worker]);
    view.rerender(<MemberHeader spaceId={SPACE_ID} member={worker} sessionWorkspaceRoot={worktree.path} />);
    await act(async () => {});
    await findWorkDir(worktree.path);
  });

  it("分段路径原样保留连续空格，不插入可复制字符", async () => {
    const local = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    const pathValue = "/Users/example/项目 资料/结算页  改版/验收 报告/最终交付目录";
    setSpace("/Users/example/项目 资料/结算页 改版", [local]);
    render(<MemberHeader spaceId={SPACE_ID} member={local} sessionWorkspaceRoot={pathValue} />);
    await act(async () => {});
    const path = await findWorkDir(pathValue);
    expect(path.textContent).toBe(pathValue);
    expect(Array.from(path.children).map((segment) => segment.textContent).join("")).toBe(pathValue);
    expect(path.getAttribute("title")).toBeNull();
    expect(path.closest("[data-member-workdir]")).toHaveAttribute("title", pathValue);
  });

  it("会话已有实际根时优先显示它，即使 Space 记录缺少 workDir", async () => {
    const local = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace(undefined, [local]);
    const view = render(<MemberHeader spaceId={SPACE_ID} member={local} sessionWorkspaceRoot="/Users/example/projects/independent" />);
    await act(async () => {});
    await findWorkDir("/Users/example/projects/independent");
    expect(screen.queryByText("默认工作区")).toBeNull();
    view.unmount();
  });

  it("会话未就绪时工作树成员先显示已知 worktree.path，切换不串成员也不回退 Space 根", async () => {
    const tePath = "~/.actspace/worktrees/te/checkout-web";
    const bePath = "~/.actspace/worktrees/be/checkout-web";
    const te = makeMember("agt_te", { name: "测试 Agent", sessionId: "ses_te", location: "local", worktree: { path: tePath, branch: "space/te", baseBranch: "main" } });
    const be = makeMember("agt_be", { name: "后端 Agent", sessionId: "ses_be", location: "local", worktree: { path: bePath, branch: "space/be", baseBranch: "main" } });
    setSpace("/Users/example/projects/shared", [te, be]);
    const view = render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_te" />);
    await findWorkDir(tePath);

    view.rerender(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_be" />);
    await findWorkDir(bePath);

    h.transcripts.set("ses_be", transcript("/Volumes/worktrees/be/checkout-web"));
    act(() => { for (const listener of h.listeners) listener(); });
    await findWorkDir("/Volumes/worktrees/be/checkout-web");
  });

  it("会话未就绪且无明确成员目录时不把 Space 公共根当成实际目录；加载后显示真实独立根", async () => {
    const local = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace("/Users/example/projects/shared", [local]);
    const view = render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    await act(async () => {});
    expect(workDirPath()).toBeNull();
    expect(screen.queryByText("工作目录 ·")).toBeNull();
    expect(document.querySelector("header p")?.textContent).toContain("模型 · 默认模型");

    view.unmount();
    h.projection = { sessionId: "ses_fe", cell: { status: "error", error: "读取失败" } };
    render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    await act(async () => {});
    expect(workDirPath()).toBeNull();
    expect(screen.queryByText("工作目录 ·")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("读取失败");
    h.projection = null;

    h.transcripts.set("ses_fe", transcript("/Users/example/projects/independent"));
    act(() => { for (const listener of h.listeners) listener(); });
    await findWorkDir("/Users/example/projects/independent");
  });

  it("加载或错误态无明确成员目录且 Space 无 workDir 时不提前显示默认工作区；就绪确认无根才回退", async () => {
    const local = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace(undefined, [local]);
    const view = render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    await act(async () => {});
    expect(workDirPath()).toBeNull();
    expect(screen.queryByText("工作目录 ·")).toBeNull();
    expect(screen.queryByText("默认工作区")).toBeNull();
    expect(document.querySelector("header p")?.textContent).toContain("模型 · 默认模型");

    view.unmount();
    h.projection = { sessionId: "ses_fe", cell: { status: "error", error: "读取失败" } };
    render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    await act(async () => {});
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("读取失败");
    expect(workDirPath()).toBeNull();
    expect(screen.queryByText("默认工作区")).toBeNull();
    expect(screen.queryByText("工作目录 ·")).toBeNull();
    h.projection = null;

    h.transcripts.set("ses_fe", transcript(""));
    act(() => { for (const listener of h.listeners) listener(); });
    await findWorkDir("默认工作区");
  });

  it("真实 ClientSessionStore 的 workspace-set 增量立即驱动成员头部新根", async () => {
    const oldRoot = "/Users/example/projects/shared";
    const newRoot = "/Users/example/项目 资料/checkout-web";
    const store = new ClientSessionStore();
    store.select("ses_fe");
    expect(store.applyEnvelope(storeProjection(oldRoot) as never)).toBe(true);
    const fromStore = () => {
      const sessionRecord = selectChatSession(store.get("ses_fe"));
      return { sessionRecord, live: { isStreaming: false, isAborting: false, runId: null, blocks: [] }, messages: [] };
    };
    h.transcripts.set("ses_fe", fromStore());
    const member = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace(oldRoot, [member]);
    render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    await findWorkDir(oldRoot);

    act(() => {
      expect(store.applyJournalUpdate({ sessionId: "ses_fe", throughJournalSeq: 1, event: workspaceSetEvent(1, newRoot) as never, values: { workspaceRoot: newRoot } })).toBe(true);
      h.transcripts.set("ses_fe", fromStore());
      for (const listener of h.listeners) listener();
    });
    await findWorkDir(newRoot);
  });

  it("无工作目录时本机保留默认工作区，服务器成员没有目录时不显示", async () => {
    const local = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace(undefined, [local]);
    const view = render(<MemberHeader spaceId={SPACE_ID} member={local} />);
    await act(async () => {});
    await findWorkDir("默认工作区");

    const server = makeMember("agt_server", { name: "EV2", sessionId: "", location: "server", local: false }) as SpaceMemberView;
    view.rerender(<MemberHeader spaceId={SPACE_ID} member={server} />);
    await act(async () => {});
    expect(screen.queryByText("工作目录 ·")).toBeNull();

    const serverWorkDir = "C:\\Users\\example\\projects\\alpha\\packages\\checkout";
    const withDir: SpaceMemberView = { ...server, workDir: serverWorkDir };
    view.rerender(<MemberHeader spaceId={SPACE_ID} member={withDir} />);
    await act(async () => {});
    await findWorkDir(serverWorkDir);
    expect(workDirPath()).toHaveClass("min-w-16", "max-w-full", "font-medium", "text-text-muted", "[overflow-wrap:anywhere]");
    expect(screen.getByText("工作目录 ·")).toHaveClass("shrink-0", "whitespace-nowrap");
  });
});
