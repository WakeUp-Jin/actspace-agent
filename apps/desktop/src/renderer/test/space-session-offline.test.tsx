import { act, cleanup, render, screen } from "@testing-library/react";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceDetail, SpaceMemberView } from "@actspace/shared";
import { memberSessionKey } from "../components/space/model/remote-member";
import type { SpaceModel } from "../components/space/model/space-store";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { MOCK_REMOTE_IDS, MOCK_SPACE_IDS } from "../mock/space-fixture";
import { setupBridge } from "./helpers/bridge";
import { makeModel, makeSpaceQueue } from "./space-panel-fixtures";

const queue = makeSpaceQueue();

// 远程成员有会话、但读不出来（会话投影报错）：连不上写「连不上」，在线时写原始原因。

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, cell: { status: "error", error: "boom" } as unknown, key: "", restore: vi.fn(async (_sessionId: string) => undefined) }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => ({ retry: vi.fn() }),
}));
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  SessionProjectionScope: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOptionalSessionProjection: () => ({ sessionId: h.key, cell: h.cell, bridge: { refreshRelated: vi.fn(async () => undefined) } }),
}));
vi.mock("../session/use-session-transcript", () => ({
  useSessionTranscript: () => ({ sessionRecord: null, historyBefore: null, live: { isStreaming: false, isAborting: false, blocks: [] }, messages: [], isCompacting: false }),
}));
vi.mock("../components/space/session/SpaceDock", () => ({ SpaceDock: () => null }));
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/right-panel/side-chat/side-chat-runtime")>()),
  useSideChatRuntime: () => ({
    localStore: { get: () => ({}), update: vi.fn(), subscribe: () => () => undefined },
    sessionStore: {},
    queue,
    retain: () => () => undefined,
    markRead: vi.fn(),
    restoreApprovals: h.restore,
  }),
}));

async function setup(connection: "online" | "offline") {
  const handle = setupBridge({}, "space");
  const result = await handle.bridge.spaces.get(MOCK_SPACE_IDS.remote);
  if (!result.ok || !result.value) throw new Error("no remote space");
  const ev2 = result.value.members.find((item) => item.agentId === MOCK_REMOTE_IDS.ev2) as SpaceMemberView;
  const member: SpaceMemberView = { ...ev2, remote: { connection, pending: 0, queued: 0, running: 0, approval: 0, approvalIds: [], version: 1, stale: false } };
  const detail: SpaceDetail = { ...result.value, members: [member, ...result.value.members.filter((item) => item !== ev2)] };
  h.model = makeModel({ detail });
  // 投影的 sessionId 和面板打开的会话对上才算「当前会话的读取结果」。
  h.key = memberSessionKey(member) ?? "";
  return member;
}

beforeEach(() => { h.cell = { status: "error", error: "boom" }; h.restore.mockClear(); });
afterEach(() => cleanup());

describe("SpaceSessionBody：读取失败", () => {
  it("远程成员连不上：写「读取失败：连不上」，不写原始错误", async () => {
    const member = await setup("offline");
    render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={member.agentId} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("读取失败：连不上");
    expect(alert).not.toHaveTextContent("boom");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("在线时读取失败照写原因", async () => {
    const member = await setup("online");
    render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={member.agentId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("读取失败：boom");
  });
});

// 窗口必改 07：页面挂载、刷新（重新挂载）、重连、刚进入「等你决定」时按会话取回仍在等的审批。
describe("SpaceSessionBody：取回待答审批", () => {
  it("协调者页挂载时取回一次；重新挂载（刷新）再取回；进入等你决定、连接变化各再取回一次", async () => {
    const detail = (await setup("online") && h.model.detail) as SpaceDetail;
    const coordinatorKey = detail.space.coordinator.sessionId;
    h.key = coordinatorKey;
    const view = render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={COORD_TAB} />);
    expect(h.restore).toHaveBeenCalledTimes(1);
    expect(h.restore).toHaveBeenLastCalledWith(coordinatorKey);
    view.unmount();
    render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={COORD_TAB} />);
    expect(h.restore).toHaveBeenCalledTimes(2);
  });

  it("成员页：连接状态变了再取回，没变就不重复取", async () => {
    const member = await setup("online");
    const view = render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={member.agentId} />);
    expect(h.restore).toHaveBeenCalledTimes(1);
    view.unmount();
    const offline = await setup("offline");
    render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={offline.agentId} />);
    await act(async () => {});
    expect(h.restore).toHaveBeenCalledTimes(2);
  });
});
