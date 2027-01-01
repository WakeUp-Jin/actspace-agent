import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createEmptyStreamingState, createLiveRunStore } from "@actspace/client/live";
import type { MessageBlock, SessionRecord } from "@actspace/shared";
import { groupMessagesIntoTurns, userInputHistory } from "../components/conversation/turns";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { buildStream } from "../components/space/session/space-timeline";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { createSessionLocalStore } from "../session/session-local-store";
import { selectTranscriptStructure } from "../session/live-runs/transcript-tail";
import { setupBridge } from "./helpers/bridge";

const fixture = vi.hoisted(() => ({ record: null as SessionRecord | null, id: "" }));
const runtime = {
  liveRuns: createLiveRunStore(), localStore: createSessionLocalStore(), sessionStore: {},
  retain: (id: string) => { fixture.id = id; return () => undefined; },
  markRead: vi.fn(), queue: { tasks: { snapshot: () => undefined }, refresh: vi.fn() },
};
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (original) => ({
  ...await original<typeof import("../components/right-panel/side-chat/side-chat-runtime")>(), useSideChatRuntime: () => runtime,
}));
vi.mock("../session/session-store", async (original) => ({
  ...await original<typeof import("../session/session-store")>(), useChatSessionRecord: () => ({ sessionRecord: fixture.record, historyBefore: null }),
}));
vi.mock("../components/Composer", () => ({ Composer: () => <div data-testid="composer" /> }));
vi.mock("../components/space/session/use-space-agent-model", () => ({ useSpaceAgentModel: () => ({}) }));
vi.mock("../components/space/dock/DockTray", () => ({ DockTray: () => null }));
vi.mock("../components/conversation/turns", async (original) => {
  const real = await original<typeof import("../components/conversation/turns")>();
  return { ...real, groupMessagesIntoTurns: vi.fn(real.groupMessagesIntoTurns), userInputHistory: vi.fn(real.userInputHistory) };
});
vi.mock("../components/space/session/space-timeline", async (original) => {
  const real = await original<typeof import("../components/space/session/space-timeline")>();
  return { ...real, buildStream: vi.fn(real.buildStream) };
});

afterEach(() => { cleanup(); runtime.liveRuns.end(fixture.id); resetSpaceStores(); vi.clearAllMocks(); });

function append(delta: string, messageId = "m", type: "assistant_text_delta" | "assistant_thinking_delta" = "assistant_text_delta") {
  runtime.liveRuns.applyStreamEvent({ type, sessionId: fixture.id, agentRunId: "r", turnId: "t", llmCallId: "c", messageId, delta }, () => undefined);
}

it.each([10, 2000])("Space 有 %i 条历史时追加 30 次正文，更新末行但不重复分轮、排时间线或读输入历史", async size => {
  setupBridge({}, "space");
  const messageBlocks: MessageBlock[] = Array.from({ length: size }, (_, index) => ({
    kind: index % 2 === 0 ? "user" : "assistant", id: "old-" + index, sourceSeq: index,
    content: "之前的消息", createdAt: "2026-12-25T09:00:00.000Z",
  }));
  fixture.record = { meta: { workspaceRoot: "/tmp/workspace" }, messageBlocks, events: [] } as unknown as SessionRecord;
  render(<TooltipProvider><RightPanelProvider><SpaceSessionView spaceId={MOCK_SPACE_IDS.checkout} tabKey={COORD_TAB} /></RightPanelProvider></TooltipProvider>);
  await screen.findByTestId("composer");
  const store = runtime.liveRuns;
  act(() => {
    store.start({ sessionId: fixture.id, agentRunId: "r", state: createEmptyStreamingState(), userBlock: null, aborting: false });
    append("正在核对");
  });
  await screen.findByText("正在核对");
  const checks = [groupMessagesIntoTurns, userInputHistory, buildStream];
  for (const check of checks) { expect(check).toHaveBeenCalled(); vi.mocked(check).mockClear(); }
  for (let i = 0; i < 30; i++) act(() => append("甲"));
  await waitFor(() => expect(document.body).toHaveTextContent("正在核对" + "甲".repeat(30)), { timeout: 2500 });
  for (const check of checks) expect(check).not.toHaveBeenCalled();
  act(() => append("下一条回复", "m2"));
  await screen.findByText("下一条回复");
  for (const check of checks) expect(check).toHaveBeenCalled();
});

it("保留标点变为可读文字、思考换段和恢复后与落盘正文重复时的显隐变化", () => {
  const store = runtime.liveRuns;
  fixture.id = "s";
  store.start({ sessionId: fixture.id, agentRunId: "r", state: createEmptyStreamingState(), userBlock: null, aborting: false });
  const select = selectTranscriptStructure(null);
  const read = () => select(store.view("s"));
  append(".");
  const hidden = read();
  append("正文");
  const first = read();
  expect(first).not.toBe(hidden);
  append("继续");
  expect(read()).toBe(first);
  append("思考", "think", "assistant_thinking_delta");
  const thinking = read();
  expect(thinking).not.toBe(first);
  append("更多", "think", "assistant_thinking_delta");
  expect(read()).toBe(thinking);
  const recovered = selectTranscriptStructure({ events: [], messageBlocks: [{ kind: "assistant", runId: "r", content: "已经定稿" }] } as unknown as SessionRecord);
  const restored = () => recovered({ ...store.view("s"), recovered: true });
  append("已经", "m2");
  const partial = restored();
  append("定稿", "m2");
  const settled = restored();
  expect(settled).not.toBe(partial);
  append("的下一句", "m2");
  expect(restored()).not.toBe(settled);
});
