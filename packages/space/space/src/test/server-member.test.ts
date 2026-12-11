import { createHash } from "node:crypto";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MainAgentInbox } from "@actspace/agent";
import { serverAgentId, type AgentModelRef } from "@actspace/shared";
import type { SpaceServerPort, SpaceServerStatus } from "../ports.js";
import { fixture } from "./helpers.js";

const model: AgentModelRef = { model: "openai:gpt-server" as AgentModelRef["model"], thinking: null };
function serverPort(initial: Record<string, SpaceServerStatus | undefined> = {}) {
  const statuses = new Map(Object.entries(initial));
  const port = {
    status: vi.fn((hostId: string) => statuses.get(hostId)),
    sendFile: vi.fn(async (_input: unknown) => ({ path: "/srv/actspace-received/Build/a.md" })),
  } satisfies SpaceServerPort;
  return { port, statuses };
}
const online: SpaceServerStatus = { state: "connected", spaceMember: true };

async function setup(hosts: Record<string, SpaceServerStatus | undefined> = { h1: online, h2: online }) {
  const servers = serverPort(hosts);
  const worktrees = { create: vi.fn(async () => ({ status: "failed" as const, message: "no git" })), remove: vi.fn() };
  const f = await fixture({ servers: () => servers.port, worktrees: () => worktrees as never });
  const agent = await f.roster.upsertServerAgent({ hostId: "h1", name: "测试服", model });
  const hand = await f.roster.upsertServerAgent({ hostId: "h2", name: "EV", model: null });
  return { ...f, servers, worktrees, agent, hand };
}
const pending = async (f: Awaited<ReturnType<typeof setup>>, sessionId: string) =>
  new MainAgentInbox(await f.runtime.open(sessionId)).pending().length;

describe("server members", () => {
  it("adds a server Agent as a server member without a worktree; a model-less one starts as a hand", async () => {
    const f = await setup();
    const space = f.detail.space;
    const added = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    expect(added.member).toMatchObject({ agentId: serverAgentId("h1"), location: "server", serverMode: "agent" });
    expect(added.member.worktree).toBeUndefined();
    // 本机记录会话照常建，带归属和 space，工作目录是 Space 的工作目录。
    expect(f.runtime.create).toHaveBeenLastCalledWith("/work", expect.objectContaining({ agentId: f.agent.id, space: { spaceId: space.id, role: "worker" } }));
    const hand = await f.service.addMember(space.id, { agentId: f.hand.id, addedBy: "coordinator" });
    expect(hand.member).toMatchObject({ location: "server", serverMode: "hand" });
    expect(f.worktrees.create).not.toHaveBeenCalled();
    // 服务器成员不占「第一个本机成员」：下一个本机成员仍然是第二个，要建工作树。
    const second = await f.roster.create({ name: "Second" });
    await f.service.addMember(space.id, { agentId: second.id, addedBy: "user" });
    expect(f.worktrees.create).toHaveBeenCalledTimes(1);
    expect((await f.service.get(space.id))!.members.find((m) => m.agentId === f.agent.id)).toMatchObject({ local: false, name: "测试服" });
  });

  it("refuses an old server and an unknown server, without creating a session", async () => {
    const f = await setup({ h1: { state: "connected", spaceMember: false } });
    const before = (f.runtime.create as ReturnType<typeof vi.fn>).mock.calls.length;
    await expect(f.service.addMember(f.detail.space.id, { agentId: f.agent.id, addedBy: "user" })).rejects.toMatchObject({
      code: "SERVER_TOO_OLD",
      message: "这台服务器的版本太旧，先在服务器上运行 actspace-agent upgrade。",
    });
    await expect(f.service.addMember(f.detail.space.id, { agentId: f.hand.id, addedBy: "user" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((f.runtime.create as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before);
  });

  it("a hand does not receive letters: message and task refuse with the hand sentence, nothing is written", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.hand.id, addedBy: "user" });
    await expect(
      f.service.deliver({ kind: "agent", spaceId: space.id, from: { kind: "coordinator" }, to: [{ kind: "agent", agentId: f.hand.id }], text: "hi" }),
    ).rejects.toMatchObject({ code: "SERVER_IS_HAND", message: "EV 现在是手，不收信。要用它的工具，直接调用。" });
    expect(() => f.service.assertCanReceive(space.id, f.hand.id)).toThrow(/现在是手，不收信/);
    expect(await pending(f, member.sessionId)).toBe(0);
    expect((await f.service.messages(space.id)).entries).toHaveLength(0);
  });

  it("the switch: agent <-> hand, a model-less server cannot be opened, a local member has no switch", async () => {
    const f = await setup();
    const space = f.detail.space;
    await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await f.service.addMember(space.id, { agentId: f.hand.id, addedBy: "user" });
    const changes: string[] = [];
    f.service.observe(space.id, (c) => changes.push(c.type));
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    expect((await f.service.get(space.id))!.members.find((m) => m.agentId === f.agent.id)?.serverMode).toBe("hand");
    expect(changes).toContain("members-changed");
    await f.service.setServerMode(space.id, f.agent.id, "agent");
    await expect(f.service.setServerMode(space.id, f.hand.id, "agent")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(f.service.setServerMode(space.id, f.detail.space.members[0]!.agentId, "hand")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    const reopened = await f.reopen();
    expect((await reopened.get(space.id))!.members.find((m) => m.agentId === f.agent.id)?.serverMode).toBe("agent");
  });

  it("opening the switch wakes the letters already in the mailbox; closing it does not run anything", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await f.service.deliver({ kind: "agent", spaceId: space.id, from: { kind: "coordinator" }, to: [{ kind: "agent", agentId: f.agent.id }], text: "first" });
    const woke = f.runs.get(member.sessionId) ?? 0;
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    expect(f.runs.get(member.sessionId) ?? 0).toBe(woke);
    await f.service.setServerMode(space.id, f.agent.id, "agent");
    expect(f.runs.get(member.sessionId) ?? 0).toBe(woke + 1);
  });

  it("the server losing its model turns the open member into a hand", async () => {
    const f = await setup();
    const space = f.detail.space;
    await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await f.roster.setServerAgentModel("h1", null);
    await vi.waitFor(async () =>
      expect((await f.service.get(space.id))!.members.find((m) => m.agentId === f.agent.id)?.serverMode).toBe("hand"),
    );
  });

  it("an offline server keeps the letter in the mailbox without waking; coming back wakes only members with mail", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    const quiet = await f.roster.upsertServerAgent({ hostId: "h3", name: "安静", model });
    f.servers.statuses.set("h3", online);
    const other = await f.service.addMember(space.id, { agentId: quiet.id, addedBy: "user" });
    f.servers.statuses.set("h1", { state: "offline", spaceMember: true });
    const runs = f.runs.get(member.sessionId) ?? 0;
    await f.service.deliver({ kind: "agent", spaceId: space.id, from: { kind: "coordinator" }, to: [{ kind: "agent", agentId: f.agent.id }], text: "while away" });
    expect(await pending(f, member.sessionId)).toBe(1);
    expect(f.runs.get(member.sessionId) ?? 0).toBe(runs);
    f.servers.statuses.set("h1", online);
    expect(await f.service.wakeServerMembers("h1")).toBe(1);
    expect(f.runs.get(member.sessionId) ?? 0).toBe(runs + 1);
    expect(f.runs.get(other.member.sessionId) ?? 0).toBe(0);
  });

  it("a removed server leaves the member in place (only removable); removing it keeps the library name", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await f.roster.removeServerAgent("h1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const detail = (await f.service.get(space.id))!;
    expect(detail.members.find((m) => m.agentId === f.agent.id)).toMatchObject({ name: "测试服", location: "server" });
    expect(await f.service.admission(member.sessionId, { spaceId: space.id, role: "worker" })).toMatchObject({ ok: false });
    await f.service.removeMember(space.id, f.agent.id);
    expect((await f.service.get(space.id))!.members.some((m) => m.agentId === f.agent.id)).toBe(false);
  });

  it("stores the display name on the member, follows a roster rename, and still shows it after the server is removed and the app restarts", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    expect(member.displayName).toBe("测试服");
    await f.roster.renameServerAgent("h1", "新名字");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await f.service.get(space.id))!.space.members.find((m) => m.agentId === f.agent.id)?.displayName).toBe("新名字");
    await f.roster.removeServerAgent("h1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const next = await f.reopen();
    const restarted = (await next.get(space.id))!.members.find((m) => m.agentId === f.agent.id);
    expect(restarted).toMatchObject({ name: "新名字", location: "server" });
    // 手成员同样存名字；本机成员没有这个字段。
    const hand = await next.addMember(space.id, { agentId: f.hand.id, addedBy: "user" });
    expect(hand.member.displayName).toBe("EV");
    expect((await next.get(space.id))!.space.members[0]).not.toHaveProperty("displayName");
  });
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function* chunks(text: string, size = 4) {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += size) yield new Uint8Array(bytes.subarray(at, at + size));
}

describe("files from the server go to received/<server name>/", () => {
  it("writes the file, renames a duplicate before the extension, and records a delivery from the server", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    const receive = (name: string, text: string) =>
      f.service.receiveServerFile({ sessionId: member.sessionId, name, size: Buffer.byteLength(text), sha256: sha(text), chunks: chunks(text) });
    const one = await receive("report.md", "# one");
    const two = await receive("report.md", "# two");
    expect(one.path).toBe(join(f.root, "spaces", space.id, "received", "测试服", "report.md"));
    expect(two.path).toBe(join(f.root, "spaces", space.id, "received", "测试服", "report (2).md"));
    expect(await readFile(two.path, "utf8")).toBe("# two");
    const library = await f.service.library(space.id);
    expect(library.map((e) => e.name).sort()).toEqual(["report (2).md", "report.md"]);
    expect(library[0]).toMatchObject({ from: { hostId: "h1" }, exists: true, deliveredBy: { role: "member", name: "测试服", removed: false } });
  });

  it("keeps a name that tries to climb out inside the server folder", async () => {
    const f = await setup();
    const { member } = await f.service.addMember(f.detail.space.id, { agentId: f.agent.id, addedBy: "user" });
    const result = await f.service.receiveServerFile({ sessionId: member.sessionId, name: "../../evil.md", size: 1, sha256: sha("x"), chunks: chunks("x") });
    expect(result.path).toBe(join(f.root, "spaces", f.detail.space.id, "received", "测试服", "_.._evil.md"));
  });

  it("rejects a size or checksum mismatch and leaves nothing behind; a hand cannot send files", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await expect(f.service.receiveServerFile({ sessionId: member.sessionId, name: "a.md", size: 3, sha256: sha("zzz"), chunks: chunks("abc") })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(f.service.receiveServerFile({ sessionId: member.sessionId, name: "a.md", size: 5, sha256: sha("abc"), chunks: chunks("abc") })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await f.service.library(space.id)).toEqual([]);
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    await expect(f.service.receiveServerFile({ sessionId: member.sessionId, name: "a.md", size: 3, sha256: sha("abc"), chunks: chunks("abc") })).rejects.toMatchObject({ code: "SERVER_IS_HAND" });
  });
});

describe("coordinator send_file to a server member", () => {
  async function withWorkDir() {
    const f = await setup();
    const dir = join(f.root, "work");
    await mkdir(dir, { recursive: true });
    const space = (await f.service.create({ name: "Files", workDir: dir })).space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    return { f, dir, space, member, coordinator: space.coordinator.sessionId };
  }

  it("checks the file and hands it to the port; the member is found by name or id", async () => {
    const { f, dir, space, member, coordinator } = await withWorkDir();
    await writeFile(join(dir, "a.md"), "hello");
    const real = await (await import("node:fs/promises")).realpath(join(dir, "a.md"));
    expect(await f.service.sendFileToServer({ sessionId: coordinator, path: "a.md", to: "测试服", description: "文档" })).toEqual({ path: "/srv/actspace-received/Build/a.md", size: 5 });
    expect(f.servers.port.sendFile).toHaveBeenCalledWith({ hostId: "h1", spaceId: space.id, spaceName: "Files", memberSessionId: member.sessionId, filePath: real, name: "a.md", description: "文档" });
    await f.service.sendFileToServer({ sessionId: coordinator, path: join(dir, "a.md"), to: f.agent.id });
    expect(f.servers.port.sendFile).toHaveBeenCalledTimes(2);
  });

  it("refuses a path outside the work directory, a symlink, a directory and a missing file", async () => {
    const { f, dir, coordinator } = await withWorkDir();
    await writeFile(join(f.root, "secret.txt"), "s");
    await symlink(join(f.root, "secret.txt"), join(dir, "link.txt"));
    await mkdir(join(dir, "sub"));
    for (const path of [join(f.root, "secret.txt"), "../secret.txt", "link.txt", "sub", "missing.md"])
      await expect(f.service.sendFileToServer({ sessionId: coordinator, path, to: "测试服" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(f.servers.port.sendFile).not.toHaveBeenCalled();
  });

  it("allows a library file outside the work directory, and refuses to / from the wrong members", async () => {
    const { f, space, member, coordinator } = await withWorkDir();
    const received = await f.service.receiveServerFile({ sessionId: member.sessionId, name: "r.md", size: 1, sha256: sha("x"), chunks: chunks("x") });
    await f.service.sendFileToServer({ sessionId: coordinator, path: received.path, to: "测试服" });
    expect(f.servers.port.sendFile).toHaveBeenCalledTimes(1);
    const local = f.detail.space.members[0]!;
    await expect(f.service.sendFileToServer({ sessionId: coordinator, path: received.path, to: local.agentId })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(f.service.sendFileToServer({ sessionId: member.sessionId, path: received.path, to: "测试服" })).rejects.toMatchObject({ code: "NOT_MEMBER" });
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    await expect(f.service.sendFileToServer({ sessionId: coordinator, path: received.path, to: "测试服" })).rejects.toMatchObject({ code: "SERVER_IS_HAND" });
  });

  it("fails fast when the server is offline, and lists open server members only", async () => {
    const { f, space, dir, coordinator } = await withWorkDir();
    await writeFile(join(dir, "a.md"), "hello");
    expect(f.service.openServerMembers(space.id).map((m) => m.name)).toEqual(["测试服"]);
    f.servers.statuses.set("h1", { state: "offline", spaceMember: true });
    await expect(f.service.sendFileToServer({ sessionId: coordinator, path: "a.md", to: "测试服" })).rejects.toMatchObject({ code: "DELIVERY_FAILED" });
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    expect(f.service.openServerMembers(space.id)).toEqual([]);
  });
});
