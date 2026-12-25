import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import type { SessionTranscript } from "../session/use-session-transcript";
import { TooltipProvider } from "../components/ui/Tooltip";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { setupBridge } from "./helpers/bridge";

// 成员在输出时，对话区每一帧都重渲染；输入区（审批托盘、状态行、输入框）和这一帧的内容无关，不该跟着渲染。
// 几个成员同时在跑的时候，这是界面进程里每帧都要做的事。

const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    transcript: null as unknown,
    composerRenders: 0,
    listeners,
    set(next: unknown) { this.transcript = next; for (const listener of listeners) listener(); },
  };
});
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  SessionProjectionScope: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../session/use-session-transcript", async () => {
  const { useSyncExternalStore } = await import("react");
  return { useSessionTranscript: () => useSyncExternalStore((onChange) => { h.listeners.add(onChange); return () => h.listeners.delete(onChange); }, () => h.transcript) };
});
vi.mock("../components/Composer", () => ({ Composer: () => { h.composerRenders += 1; return <div data-testid="composer" />; } }));
vi.mock("../components/space/session/use-space-agent-model", () => ({ useSpaceAgentModel: () => ({}) }));
vi.mock("../components/space/dock/DockTray", () => ({ DockTray: () => null }));
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (importOriginal) => {
  const { createSessionLocalStore } = await import("../session/session-local-store");
  const runtime = {
    localStore: createSessionLocalStore(),
    sessionStore: {},
    retain: () => () => undefined,
    markRead: vi.fn(),
    queue: { tasks: { snapshot: () => undefined }, refresh: vi.fn() },
  };
  return { ...(await importOriginal<typeof import("../components/right-panel/side-chat/side-chat-runtime")>()), useSideChatRuntime: () => runtime };
});

afterEach(() => { cleanup(); resetSpaceStores(); });

const user: MessageBlock = { kind: "user", id: "user-1", content: "把支付方式选择拆成独立模块", createdAt: "2026-12-25T09:00:00.000Z" };
const reply = (text: string): MessageBlock => ({ kind: "assistant", id: "reply-1", content: text, createdAt: "2026-12-25T09:00:01.000Z" });
// 持久化记录在流式期间不变：正文只走实时通道。
const record = { meta: { workspaceRoot: "/tmp/workspace" }, contextSnapshot: null, contextState: null } as unknown as SessionTranscript["sessionRecord"];
const frame = (text: string, streaming: boolean): SessionTranscript => ({
  sessionRecord: record,
  historyBefore: null,
  live: { isStreaming: streaming, isAborting: false, blocks: [reply(text)] } as unknown as SessionTranscript["live"],
  messages: [user, reply(text)],
  isCompacting: false,
});

it("does not render the input area again for each streamed frame", async () => {
  setupBridge({}, "space");
  h.transcript = frame("先", true);
  render(<TooltipProvider><RightPanelProvider><SpaceSessionView spaceId={MOCK_SPACE_IDS.checkout} tabKey={COORD_TAB} /></RightPanelProvider></TooltipProvider>);
  await screen.findByTestId("composer");
  await act(async () => {});
  const before = h.composerRenders;

  let text = "先";
  for (let index = 0; index < 30; index += 1) {
    text += "看一下名册";
    const next = frame(text, true);
    act(() => h.set(next));
  }
  // 对话区确实跟着更新了（流式正文的排版是降频的，等它追上）。
  await waitFor(() => expect(document.body).toHaveTextContent("先看一下名册"));
  expect(h.composerRenders - before).toBe(0);

  // 运行结束是输入区要知道的事：发送按钮要换回来。
  act(() => h.set(frame(text, false)));
  expect(h.composerRenders - before).toBe(1);
});
