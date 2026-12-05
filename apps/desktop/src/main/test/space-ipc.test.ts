// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
import { createSpaceSender, librarySegments, registerSpaceIpc } from "../space/space-ipc";
import { SpaceWatchHub } from "../space/watch-hub";
import type { SpaceIpcServices } from "../space/space-services";

afterEach(() => { handlers.clear(); vi.clearAllMocks(); vi.restoreAllMocks(); });

const ROOTS: string[] = [];
afterEach(async () => { await Promise.all(ROOTS.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function setup(services: SpaceIpcServices, options: { dataRoot?: string; showItemInFolder?: (path: string) => void } = {}) {
  const { window, event } = trustedWindow();
  const hub = new SpaceWatchHub({ services: () => services, send: { agents: () => undefined, spaces: () => undefined, space: () => undefined } });
  const showItemInFolder = options.showItemInFolder ?? vi.fn();
  registerSpaceIpc({ getMainWindow: () => window as never, services: () => services, hub, dataRoot: options.dataRoot ?? "/nonexistent", showItemInFolder });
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
  it("accepts clean relative paths and rejects anything that can leave the library", () => {
    expect(librarySegments("artifacts/a.md")).toEqual(["artifacts", "a.md"]);
    expect(librarySegments("a.md")).toEqual(["a.md"]);
    for (const bad of ["", "/etc/passwd", "../x", "a/../../x", "a//b", "./a", "a/.", "a\\b", "a\0b", "a/"]) expect(librarySegments(bad), bad).toBeUndefined();
  });

  async function library() {
    const dataRoot = await mkdtemp("/tmp/actspace-space-ipc-");
    ROOTS.push(dataRoot);
    const libraryDir = join(dataRoot, "spaces", "spc_abc", "library");
    await mkdir(join(libraryDir, "artifacts"), { recursive: true });
    await writeFile(join(libraryDir, "artifacts", "a.md"), "a");
    await writeFile(join(dataRoot, "outside.txt"), "secret");
    await symlink(join(dataRoot, "outside.txt"), join(libraryDir, "artifacts", "link.md"));
    const entries: SpaceLibraryEntry[] = ["artifacts/a.md", "artifacts/link.md", "artifacts/missing.md", "../outside.txt"].map((path) => ({ path, origin: "artifact", size: 1, modifiedAt: "t" }));
    return { dataRoot, libraryDir, entries };
  }

  it("shows a listed file in Finder", async () => {
    const { dataRoot, libraryDir, entries } = await library();
    const { call, showItemInFolder } = setup({ space: { library: async () => entries } as never }, { dataRoot });
    await expect(call(contract.spaces.revealLibraryFile, { spaceId: "spc_abc", path: "artifacts/a.md" })).resolves.toEqual({ ok: true, value: undefined });
    expect(showItemInFolder).toHaveBeenCalledTimes(1);
    expect(String((showItemInFolder as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toMatch(/spaces\/spc_abc\/library\/artifacts\/a\.md$/);
    expect(libraryDir).toBeTruthy();
  });

  it("refuses traversal, unlisted files, missing files and a symlink that points outside the library", async () => {
    const { dataRoot, entries } = await library();
    const { call, showItemInFolder } = setup({ space: { library: async () => entries } as never }, { dataRoot });
    const reveal = (path: string, spaceId = "spc_abc") => call(contract.spaces.revealLibraryFile, { spaceId, path });
    await expect(reveal("../outside.txt")).resolves.toMatchObject({ ok: false, code: "INVALID_ARGUMENT" });
    await expect(reveal("artifacts/other.md")).resolves.toMatchObject({ ok: false, code: "NOT_FOUND" });
    await expect(reveal("artifacts/missing.md")).resolves.toMatchObject({ ok: false, code: "NOT_FOUND" });
    await expect(reveal("artifacts/link.md")).resolves.toMatchObject({ ok: false, code: "INVALID_ARGUMENT" });
    await expect(reveal("artifacts/a.md", "not-a-space")).resolves.toMatchObject({ ok: false });
    expect(showItemInFolder).not.toHaveBeenCalled();
  });
});
