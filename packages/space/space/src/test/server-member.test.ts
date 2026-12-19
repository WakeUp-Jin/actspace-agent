import { describe, expect, it, vi } from "vitest";
import { serverAgentId } from "@actspace/shared";
import { model, setup } from "./peer-fixture.js";

describe("server members", () => {
  it("adds a server Agent as a server member without a worktree; a model-less one starts as a hand", async () => {
    const f = await setup();
    const space = f.detail.space;
    const added = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    expect(added.member).toMatchObject({ agentId: serverAgentId("h1"), location: "server", serverMode: "agent" });
    expect(added.member.worktree).toBeUndefined();
    expect(added.member).toMatchObject({sessionId:"", address:{hostId:"h1",agentId:"agt_main"},
      binding:{ownerHostId:"owner",spaceId:space.id,pairingId:"h1",memberId:expect.any(String)}});
    expect(added.member.address?.sessionId).toBeUndefined();
    expect(f.runtime.create).toHaveBeenCalledTimes(2);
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
    const f = await setup(["h1"]);
    f.peers.request = async () => ({ memberTools:false });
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
    expect(f.calls.page(member.binding!)).toHaveLength(0);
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

  it("does not rerun a cancelled letter when switching back, and refuses a second instance", async () => {
    const f = await setup(), id = f.detail.space.id;
    const {member} = await f.service.addMember(id, {agentId:f.agent.id,addedBy:"user"});
    const other = serverAgentId("h1","agt_two");
    await f.service.addMember(id, {agentId:other,addedBy:"user"});
    await expect(f.service.setServerMode(id,other,"hand")).rejects.toMatchObject({code:"INVALID_ARGUMENT"});
    const {callId} = await f.service.sendMember(id,f.agent.id,"first","r");
    await f.service.setServerMode(id,f.agent.id,"hand");
    await f.service.setServerMode(id,f.agent.id,"agent");
    expect(f.calls.get(member.binding!.pairingId,callId)).toMatchObject({cancelled:true,pending:"cancel",handSwitch:true});
    expect(f.calls.status(member.binding!).pending).toBe(0);
  });

  it("the server losing its model turns the open member into a hand", async () => {
    const f = await setup();
    const space = f.detail.space;
    await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await f.sync("h1", "测试服", null);
    await vi.waitFor(async () =>
      expect((await f.service.get(space.id))!.members.find((m) => m.agentId === f.agent.id)?.serverMode).toBe("hand"),
    );
  });

  it("queues offline mail by binding, with its sender and context, without waking a local session", async () => {
    const f = await setup(), id = f.detail.space.id;
    const {member} = await f.service.addMember(id, {agentId:f.agent.id,addedBy:"user"});
    f.online.delete("h1");
    await f.roster.syncServerAgents("h1",null);
    await f.service.deliver({kind:"agent",spaceId:id,from:{kind:"coordinator"},to:[{kind:"agent",agentId:f.agent.id}],text:"while away"});
    expect(f.calls.page(member.binding!)[0].record).toMatchObject({call:{input:"while away",sender:"main",context:{space:{spaceId:id}}}});
    expect(f.runtime.wakeSession).not.toHaveBeenCalled();
    expect((await f.service.get(id))!.members[1].remote).toMatchObject({connection:"offline",pending:1,stale:true});
    const next = await f.reopen();
    expect((await next.get(id))!.members[1].remote?.pending).toBe(1);
    f.online.add("h1");
    expect((await next.get(id))!.members[1].remote?.connection).toBe("online");
  });

  it("a removed server leaves the member in place (only removable); removing it keeps the library name", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await f.roster.syncServerAgents("h1", []);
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
    await f.sync("h1", "新名字", model);
    // 改名是名册变化之后另起的一次保存，没有东西可以 await，所以轮询到它落盘。
    await vi.waitFor(async () =>
      expect((await f.service.get(space.id))!.space.members.find((m) => m.agentId === f.agent.id)?.displayName).toBe("新名字"),
    );
    await f.roster.syncServerAgents("h1", []);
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

it("requires a fresh binding when a deleted instance reappears in the roster", async () => {
  const f = await setup();
  const id = f.detail.space.id, agentId = f.agent.id;
  const old = await f.service.addMember(id, { agentId, addedBy: "user" });
  await f.roster.syncServerAgents("h1", []);
  await f.sync("h1", "新实例", model);
  expect((await f.service.get(id))!.members[1].remote?.connection).toBe("removed");
  expect(() => f.service.assertCanReceive(id, agentId)).toThrow();
  await expect(f.service.sendMember(id, agentId, "旧信", "a")).rejects.toMatchObject({ code: "NOT_MEMBER" });
  await expect(f.service.setServerMode(id, agentId, "hand")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  await f.service.removeMember(id, agentId);
  const fresh = await f.service.addMember(id, { agentId, addedBy: "user" });
  expect(fresh.member.binding!.memberId).not.toBe(old.member.binding!.memberId);
  expect((await f.service.get(id))!.members[1].remote?.connection).toBe("online");
});
