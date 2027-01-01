import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  useOptionalSessionProjection: () => null,
}));
vi.mock("../session/use-session-transcript", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSessionTranscript: (_runtime: unknown, sessionId: string) => {
      const value = useSyncExternalStore(
        (listener) => { h.listeners.add(listener); return () => h.listeners.delete(listener); },
        () => h.transcripts.get(sessionId),
      );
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

const transcript = (workspaceRoot: string) => ({
  sessionRecord: { meta: { workspaceRoot }, messageBlocks: [], events: [] },
  live: { isStreaming: false, isAborting: false, runId: null, blocks: [] },
  messages: [],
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

    const path = screen.getByText("/Users/example/projects/alpha-web/packages/checkout");
    expect(path).toHaveClass("min-w-0", "font-medium", "text-text-muted", "[overflow-wrap:anywhere]");
    expect(screen.queryByText("/Users/example/projects/alpha")).toBeNull();
    const meta = path.closest("[data-member-workdir]");
    expect(meta).not.toBeNull();
    expect(meta).not.toHaveClass("truncate");
    expect(path.parentElement).toHaveClass("flex-wrap");
    expect(path.parentElement).not.toHaveClass("truncate");
    expect(screen.getByText("工作目录 ·")).toHaveClass("shrink-0", "whitespace-nowrap");

    view.rerender(<MemberHeader spaceId={SPACE_ID} member={member} sessionWorkspaceRoot="/Users/example/projects/alpha-api/apps/server" />);
    await act(async () => {});
    expect(screen.getByText("/Users/example/projects/alpha-api/apps/server")).toBeInTheDocument();
    expect(screen.queryByText("/Users/example/projects/alpha-web/packages/checkout")).toBeNull();
  });

  it("成员会话页把当前会话快照的目录传给头部；切换成员和目录更新都不串会话", async () => {
    const fe = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    const be = makeMember("agt_be", { name: "后端 Agent", sessionId: "ses_be", location: "local" });
    setSpace("/Users/example/projects/shared-alpha", [fe, be]);
    h.transcripts.set("ses_fe", transcript("/Users/example/projects/shared-alpha/web"));
    h.transcripts.set("ses_be", transcript("/Users/example/projects/shared-alpha/api"));

    const view = render(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_fe" />);
    expect(await screen.findByText("/Users/example/projects/shared-alpha/web")).toBeInTheDocument();
    expect(screen.queryByText("/Users/example/projects/shared-alpha/api")).toBeNull();

    view.rerender(<SpaceSessionView spaceId={SPACE_ID} tabKey="agt_be" />);
    expect(await screen.findByText("/Users/example/projects/shared-alpha/api")).toBeInTheDocument();
    expect(screen.queryByText("/Users/example/projects/shared-alpha/web")).toBeNull();

    h.transcripts.set("ses_be", transcript("/Users/example/projects/shared-alpha/server"));
    act(() => { for (const listener of h.listeners) listener(); });
    expect(await screen.findByText("/Users/example/projects/shared-alpha/server")).toBeInTheDocument();
    expect(screen.queryByText("/Users/example/projects/shared-alpha/api")).toBeNull();
  });

  it("保留继承的 Space 目录、工作树目录和原始路径值", async () => {
    const inherited = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace("/Users/example/projects/alpha", [inherited]);
    const view = render(<MemberHeader spaceId={SPACE_ID} member={inherited} sessionWorkspaceRoot="/Users/example/projects/alpha" />);
    await act(async () => {});
    expect(screen.getByText("/Users/example/projects/alpha")).toBeInTheDocument();

    const worktree = { path: "/Users/example/.actspace/worktrees/te/checkout-web", branch: "space/te", baseBranch: "main" };
    const worker = makeMember("agt_te", { name: "测试 Agent", sessionId: "ses_te", location: "local", worktree });
    setSpace("/Users/example/projects/alpha", [worker]);
    view.rerender(<MemberHeader spaceId={SPACE_ID} member={worker} sessionWorkspaceRoot={worktree.path} />);
    await act(async () => {});
    expect(screen.getByText(worktree.path)).toBeInTheDocument();
    expect(screen.queryByText("/Users/example/projects/alpha")).toBeNull();
  });

  it("无工作目录时本机保留默认工作区，服务器成员没有目录时不显示", async () => {
    const local = makeMember("agt_fe", { name: "前端 Agent", sessionId: "ses_fe", location: "local" });
    setSpace(undefined, [local]);
    const view = render(<MemberHeader spaceId={SPACE_ID} member={local} />);
    await act(async () => {});
    expect(screen.getByText("默认工作区")).toBeInTheDocument();

    const server = makeMember("agt_server", { name: "EV2", sessionId: "", location: "server", local: false }) as SpaceMemberView;
    view.rerender(<MemberHeader spaceId={SPACE_ID} member={server} />);
    await act(async () => {});
    expect(screen.queryByText("工作目录 ·")).toBeNull();

    const serverWorkDir = "C:\\Users\\example\\projects\\alpha\\packages\\checkout";
    const withDir: SpaceMemberView = { ...server, workDir: serverWorkDir };
    view.rerender(<MemberHeader spaceId={SPACE_ID} member={withDir} />);
    await act(async () => {});
    expect(screen.getByText(serverWorkDir)).toHaveClass("min-w-0", "font-medium", "text-text-muted", "[overflow-wrap:anywhere]");
    expect(screen.getByText("工作目录 ·")).toHaveClass("shrink-0", "whitespace-nowrap");
  });
});
