// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>() }));
vi.mock("electron", () => ({ dialog: {}, nativeImage: {}, nativeTheme: {}, ipcMain: {
  handle: (channel: string, listener: (...args: any[]) => any) => handlers.set(channel, listener),
  removeHandler: (channel: string) => handlers.delete(channel), on: vi.fn(), removeListener: vi.fn(),
} }));
import { registerFixedRendererIpc, type FixedRendererIpcOptions } from "../runtime-v2/fixed-renderer-ipc";
import { trustedWindow } from "./ipc-sender-fixture";
afterEach(() => handlers.clear());

it("hides both Space roles from active and archived desktop lists and passes direct-session ownership", async () => {
  const trusted = trustedWindow();
  const item = (sessionId: string, archived: boolean, space?: { spaceId: string; role: "worker" | "coordinator" }) => ({ sessionId, createdAt: "", updatedAt: "", workspaceRoot: "/w", ownerAgentId: "agt_test", space, profileId: "test", agentForm: "agent", metadata: { title: sessionId, pinned: false, archived }, lineage: null });
  const registration = registerFixedRendererIpc({
    roots: { dataRoot: "/tmp/session-space-list", workspaceRoot: "/w" },
    registry: { subscribe: () => () => {}, subscribeRendererStream: () => () => {}, listSessions: async () => [item("direct", false), item("old-direct", true), item("worker", false, { spaceId: "spc_test", role: "worker" }), item("coordinator", true, { spaceId: "spc_test", role: "coordinator" })] },
    settings: { subscribeV4Changes: () => () => {} }, getMainWindow: () => trusted.window,
  } as unknown as FixedRendererIpcOptions);
  try {
    const list = handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.listSessions)!;
    expect(await list(trusted.event, {})).toEqual([expect.objectContaining({ id: "direct", ownerAgentId: "agt_test" })]);
    expect(await list(trusted.event, { archived: true })).toEqual([expect.objectContaining({ id: "old-direct", ownerAgentId: "agt_test" })]);
  } finally { registration.dispose(); }
});
