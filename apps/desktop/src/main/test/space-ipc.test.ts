// @vitest-environment node
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { SpaceServiceError, type SpaceLibraryEntry } from "@actspace/shared";
import { trustedWindow } from "./ipc-sender-fixture";

const { handlers, ipcMain } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel)),
    on: vi.fn(), removeListener: vi.fn(),
  };
  return { handlers, ipcMain };
});
vi.mock("electron", () => ({ ipcMain }));
import { RUNTIME_FIXED_RENDERER_CHANNELS as CHANNELS } from "@actspace/shared/runtime-v2";
import { createSpaceSender, registerSpaceIpc } from "../space/space-ipc";
import { SpaceWatchHub } from "../space/watch-hub";
import type { SpaceIpcServices } from "../space/space-services";
import type { SpaceUsageSource } from "../space/space-stats";

afterEach(() => { handlers.clear(); vi.clearAllMocks(); vi.restoreAllMocks(); });

const ROOTS: string[] = [];
afterEach(async () => { await Promise.all(ROOTS.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function setup(services: SpaceIpcServices, options: { usage?: SpaceUsageSource; showItemInFolder?: (path: string) => void } = {}) {
  const { window, event } = trustedWindow();
  const hub = new SpaceWatchHub({ services: () => services, send: { agents: () => undefined, spaces: () => undefined, space: () => undefined } });
  const showItemInFolder = options.showItemInFolder ?? vi.fn();
  registerSpaceIpc({ getMainWindow: () => window as never, services: () => services, hub, usage: () => options.usage, showItemInFolder });
  const call = (spec: { channel: string }, ...args: unknown[]) => handlers.get(spec.channel)!(event, ...args);
  return { call, showItemInFolder };
}

describe("space IPC results", () => {
  it("turns a service error with a code into { ok: false, code, message } and lets the renderer tell codes apart", async () => {
    const { call } = setup({ space: { update: async () => { throw new SpaceServiceError("ARCHIVED", "这个 Space 已归档。"); } } as never });
    await expect(call(contract.spaces.update, { spaceId: "spc_a", patch: { name: "x" } })).resolves.toEqual({ ok: false, code: "ARCHIVED", message: "这个 Space 已归档。" });
  });

  it("passes memberPermission through the update whitelist and still drops unknown fields", async () => {
    const update = vi.fn(async () => ({}));
    const { call } = setup({ space: { update } as never });
    await call(contract.spaces.update, { spaceId: "spc_a", patch: { memberPermission: "full-access", bogus: 1 } });
    expect(update).toHaveBeenCalledWith("spc_a", { memberPermission: "full-access" });
  });

  it.each([
    ["NOT_FOUND"], ["INVALID_ARGUMENT"], ["CONFLICT"], ["NOT_MEMBER"], ["NOT_GLOBAL"], ["DELIVERY_FAILED"], ["SOURCE_UNKNOWN"], ["REPLY_NOT_ALLOWED"], ["BOARD_PERMISSION_DENIED"],
  ] as const)("keeps the %s code", async (code) => {
    const { call } = setup({ roster: { promote: async () => { throw new SpaceServiceError(code, "m"); } } as never });
    await expect(call(contract.agents.promote, { agentId: "agt_a" })).resolves.toMatchObject({ ok: false, code });
  });

  it("an error without a known code is INTERNAL, and a Host that is not running is UNAVAILABLE", async () => {
    const boom = setup({ space: { list: async () => { throw new Error("disk on fire"); } } as never });
    await expect(boom.call(contract.spaces.list)).resolves.toEqual({ ok: false, code: "INTERNAL", message: "disk on fire" });
    handlers.clear();
    const down = setup({});
    for (const [spec, args] of [
      [contract.agents.list, []], [contract.spaces.list, []], [contract.spaces.board, ["spc_a"]], [contract.subscriptions.listChannels, []],
    ] as const) {
      await expect(down.call(spec, ...args)).resolves.toMatchObject({ ok: false, code: "UNAVAILABLE", message: expect.stringContaining("Harness 还没有启动") });
    }
  });

  it("wraps successes and maps an absent Agent or Space to null", async () => {
    const { call } = setup({ roster: { get: async () => undefined, list: vi.fn(async () => [{ id: "agt_a" }]) } as never, space: { get: async () => undefined } as never });
    await expect(call(contract.agents.get, "agt_x")).resolves.toEqual({ ok: true, value: null });
    await expect(call(contract.spaces.get, "spc_x")).resolves.toEqual({ ok: true, value: null });
    await expect(call(contract.agents.list)).resolves.toEqual({ ok: true, value: [{ id: "agt_a" }] });
  });

  it("lists the global roster by default and everything only when asked", async () => {
    const list = vi.fn(async () => []);
    const { call } = setup({ roster: { list } as never });
    await call(contract.agents.list);
    await call(contract.agents.list, { scope: "all" });
    expect(list.mock.calls).toEqual([[{ scope: "global" }], [{ scope: "all" }]]);
  });

  it("adds a member as the user, whatever the page sends", async () => {
    const addMember = vi.fn(async () => ({}));
    const { call } = setup({ space: { addMember } as never });
    await call(contract.spaces.addMember, { spaceId: "spc_a", agentId: "agt_a" });
    expect(addMember).toHaveBeenCalledWith("spc_a", { addedBy: "user", agentId: "agt_a" });
  });

  it("only forwards the fields the page may set when creating or editing an Agent", async () => {
    const create = vi.fn(async () => ({}));
    const update = vi.fn(async () => ({}));
    const { call } = setup({ roster: { create, update } as never });
    await call(contract.agents.create, { name: "N", description: "d", avatar: 2, model: null });
    await call(contract.agents.update, { agentId: "agt_a", patch: { name: "M" } });
    expect(create).toHaveBeenCalledWith({ name: "N", description: "d", avatar: 2, model: null });
    expect(update).toHaveBeenCalledWith("agt_a", { name: "M" });
  });

  it("forwards only engineModel when the page changes an engine Agent's model and effort", async () => {
    const update = vi.fn(async () => ({}));
    const { call } = setup({ roster: { update } as never });
    await call(contract.agents.update, { agentId: "agt_codex", patch: { engineModel: { model: "gpt-6.1-sol", effort: "high" } } });
    expect(update).toHaveBeenCalledWith("agt_codex", { engineModel: { model: "gpt-6.1-sol", effort: "high" } });
  });

  it("returns a generated secret in that one result and never logs it", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    const secret = "f".repeat(64);
    const create = vi.fn(async () => ({ id: "sb1", hasSecret: true, generatedSecret: secret }));
    const { call } = setup({ subscription: { create, list: async () => [{ id: "sb1", hasSecret: true }] } as never });
    await expect(call(contract.subscriptions.create, { spaceId: "spc_a", input: { name: "hook", source: "webhook" } })).resolves.toEqual({ ok: true, value: { id: "sb1", hasSecret: true, generatedSecret: secret } });
    await expect(call(contract.subscriptions.list, "spc_a")).resolves.toEqual({ ok: true, value: [{ id: "sb1", hasSecret: true }] });
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);
  });

  it("passes the endpoint a subscription view carries and retries a failed reply through the service", async () => {
    const endpoint = `http://127.0.0.1:4318/webhook/${"a".repeat(48)}`;
    const retryReply = vi.fn(async () => ({ replyId: "rpl_1", state: "sent" as const }));
    const { call } = setup({ subscription: { list: async () => [{ id: "sb1", hasSecret: true, endpoint }], retryReply } as never });
    await expect(call(contract.subscriptions.list, "spc_a")).resolves.toEqual({ ok: true, value: [{ id: "sb1", hasSecret: true, endpoint }] });
    await expect(call(contract.subscriptions.retryReply, { spaceId: "spc_a", eventId: "evt-1" })).resolves.toEqual({ ok: true, value: { replyId: "rpl_1", state: "sent" } });
    expect(retryReply).toHaveBeenCalledWith({ spaceId: "spc_a", eventId: "evt-1" });
  });

  it("tells the page why a reply cannot be retried", async () => {
    const { call } = setup({ subscription: { retryReply: async () => { throw new SpaceServiceError("CONFLICT", "这条回复已经发出去了，不用重试。"); } } as never });
    await expect(call(contract.subscriptions.retryReply, { spaceId: "spc_a", eventId: "evt-1" })).resolves.toEqual({ ok: false, code: "CONFLICT", message: "这条回复已经发出去了，不用重试。" });
  });

  it("does not put submitted secrets into an error message", async () => {
    const { call } = setup({ subscription: { saveChannel: async () => { throw new SpaceServiceError("INVALID_ARGUMENT", "账号信息不完整。"); } } as never });
    const result = await call(contract.subscriptions.saveChannel, { kind: "github", config: {}, secret: "ghp_topsecret", spaceId: "spc_a" });
    expect(JSON.stringify(result)).not.toContain("ghp_topsecret");
  });
});

describe("space push sender", () => {
  it("sends each push on its own channel to the main window, and drops it when the window is gone", () => {
    const { window } = trustedWindow();
    const send = vi.fn();
    (window.webContents as { send: unknown }).send = send;
    let current: typeof window | undefined = window;
    const sender = createSpaceSender(() => current as never);
    sender.agents({ type: "resync" });
    sender.spaces({ type: "resync" });
    sender.space({ spaceId: "spc_a", type: "resync" });
    expect(send.mock.calls).toEqual([
      [CHANNELS.agentsChanged, { type: "resync" }],
      [CHANNELS.spacesChanged, { type: "resync" }],
      [CHANNELS.spaceChanged, { spaceId: "spc_a", type: "resync" }],
    ]);
    send.mockClear();
    current = { ...window, isDestroyed: () => true };
    sender.agents({ type: "resync" });
    current = undefined;
    sender.spaces({ type: "resync" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("space library files", () => {
  async function library() {
    const dir = await mkdtemp("/tmp/actspace-space-ipc-");
    ROOTS.push(dir);
    await writeFile(join(dir, "a.md"), "a");
    await writeFile(join(dir, "outside.txt"), "secret");
    await symlink(join(dir, "outside.txt"), join(dir, "link.md"));
    const entry = (path: string, exists = true): SpaceLibraryEntry => ({
      path, name: path.split("/").pop()!, deliveredAt: "2026-12-06T08:00:00.000Z", deliveredBy: { role: "coordinator", name: "协调 Agent", removed: false }, sessionId: "ses_c", exists,
    });
    const entries = [entry(join(dir, "a.md")), entry(join(dir, "link.md")), entry(join(dir, "missing.md"), false)];
    return { dir, entries };
  }

  it("shows a recorded file in Finder, by its absolute path", async () => {
    const { dir, entries } = await library();
    const { call, showItemInFolder } = setup({ space: { library: async () => entries } as never });
    await expect(call(contract.spaces.revealLibraryFile, { spaceId: "spc_abc", path: join(dir, "a.md") })).resolves.toEqual({ ok: true, value: undefined });
    expect(showItemInFolder).toHaveBeenCalledTimes(1);
    expect(showItemInFolder).toHaveBeenCalledWith(join(dir, "a.md"));
  });

  it("accepts only paths that are in the Space's delivery record: relative, unrecorded, deleted and bad ids are refused", async () => {
    const { dir, entries } = await library();
    const { call, showItemInFolder } = setup({ space: { library: async () => entries } as never });
    const reveal = (path: string, spaceId = "spc_abc") => call(contract.spaces.revealLibraryFile, { spaceId, path });
    await expect(reveal("a.md")).resolves.toMatchObject({ ok: false, code: "INVALID_ARGUMENT" });
    await expect(reveal(join(dir, "outside.txt"))).resolves.toMatchObject({ ok: false, code: "NOT_FOUND" });
    await expect(reveal("/etc/passwd")).resolves.toMatchObject({ ok: false, code: "NOT_FOUND" });
    await expect(reveal(join(dir, "missing.md"))).resolves.toMatchObject({ ok: false, code: "NOT_FOUND" });
    await expect(reveal(join(dir, "a.md"), "not-a-space")).resolves.toMatchObject({ ok: false });
    expect(showItemInFolder).not.toHaveBeenCalled();
  });
});

describe("spaces.stats", () => {
  const usage = { spaceId: "spc_a", sessions: [{ sessionId: "s_c", usage: { requestCount: 2, costUsd: 0.5, unknownCostRequestCount: 0, inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 11 }, runs: 2, failedRuns: 0, busyMs: 3000, subagents: 0 }], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } };
  const detail = { space: { schemaVersion: 1, id: "spc_a", name: "S", instructions: "", avatar: 0, coordinator: { sessionId: "s_c", model: null }, members: [], state: "active", createdAt: "2026-12-01T00:00:00.000Z" }, coordinator: {}, members: [] };
  const counts = { coordinatorToMembers: 0, membersToCoordinator: 0, membersResults: 0, externalToCoordinator: 0, externalBySource: [], coordinatorToExternal: 0 };

  it("puts the read-model usage, the message counts and the board together", async () => {
    const getSpaceUsage = vi.fn(async () => usage);
    const { call } = setup(
      { space: { get: async () => detail, messageStats: async () => counts } as never, board: { read: async () => ({ spaceId: "spc_a", version: 0, tasks: [], notices: [] }) } as never },
      { usage: { getSpaceUsage } },
    );
    const result = await call(contract.spaces.stats, "spc_a");
    expect(getSpaceUsage).toHaveBeenCalledWith("spc_a");
    expect(result).toMatchObject({ ok: true, value: { spaceId: "spc_a", totals: { busyMs: 3000, runs: 2, usage: { requestCount: 2 } }, agents: [{ role: "coordinator", name: "协调 Agent" }] } });
  });

  it("is NOT_FOUND for an unknown Space and UNAVAILABLE while the stats service is not up", async () => {
    const services = { space: { get: async () => null } as never };
    await expect(setup(services, { usage: { getSpaceUsage: async () => usage } }).call(contract.spaces.stats, "spc_a")).resolves.toMatchObject({ ok: false, code: "NOT_FOUND" });
    const down = setup({ space: { get: async () => detail } as never });
    await expect(down.call(contract.spaces.stats, "spc_a")).resolves.toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });
});
