import { join } from "node:path";
import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import { PeerCalls } from "@actspace/connections";
import { MainAgentInbox } from "@actspace/agent";
import { serverAgentId } from "@actspace/shared";
import { HostError, type CallExecutor, type CallResult, type PeerRequest } from "@actspace/shared/host-protocol";
import { onFixtureClose } from "./helpers.js";
import { setup } from "./peer-fixture.js";

async function pair(ceiling: "default" | "full-access" = "default") {
  const f = await setup();
  const id = f.detail.space.id, agent = f.agent.id, other = serverAgentId("h1","agt_two");
  const {member} = await f.service.addMember(id,{agentId:agent,addedBy:"user"});
  await f.service.addMember(id,{agentId:other,addedBy:"user"});
  const b = member.binding!;
  const tasks = new Map<string,NonNullable<Awaited<ReturnType<CallExecutor["inspect"]>>>>();
  const sessions = new Set<string>(), runs: string[] = [], archives: boolean[] = [];
  const applied: string[] = [];
  const peer = { pairingId:"h1", hostId:"owner", direction:"initiator" as const };
  let send!: (request: PeerRequest) => Promise<unknown>;
  const executor = new PeerCalls(join(f.root,"executor"), {
    ...f.peers, localHostId: () => "h1", identity: () => peer, online: () => [peer],
    policy: () => ({ calls: true, tools: false, permissionCeiling: ceiling }),
    onRequest: fn => { send = p => fn(peer,p); return () => {}; },
  }, () => undefined);
  executor.setExecutor({
    async ensure(_,sid) { sessions.add(sid); return "/srv/space"; },
    async submit(_,call,mode) {
      applied.push(mode);
      const taskId = "task-" + call.callId;
      runs.push(call.input);
      tasks.set(call.callId,{taskId,state:"running"});
      return taskId;
    },
    async inspect(_,key) { return tasks.get(key) ?? null; },
    async archive(_,value) { archives.push(value); },
    async cancel(_,key) { finish(key,"cancelled"); },
    async permission(_,mode) { applied.push(mode); },
  });
  onFixtureClose(async () => { await executor.dispose(); });
  const before = f.peers.request;
  f.peers.request = (host,p) => p.method.startsWith("call.") || p.method.startsWith("binding.") ||
    p.method === "member.ensure" || p.method.startsWith("permission.") ? send(p) : before(host,p);
  function finish(key:string,outcome:CallResult["outcome"]="completed") {
    const result:CallResult = { outcome,reply:"完整答复" + "甲".repeat(2100) + "结束",usage:{
      requests:2,inputTokens:4,outputTokens:3,totalTokens:7,cacheReadTokens:0,cacheWriteTokens:0,costUsd:1,
      unpricedRequests:0,models:{mock:2},tools:{read:{calls:1,failures:0}},approvalMs:600000,durationMs:610000,subagents:1 } };
    Object.assign(tasks.get(key)!, {state:"done", result});
  }
  const submit = async (text:string, target=agent) => (await f.service.sendMember(id,target,text,text)).callId;
  const inbox = new MainAgentInbox(await f.runtime.open(f.detail.space.coordinator.sessionId));
  return {f,id,b,agent,other,tasks,runs,archives,sessions,finish,submit,inbox,applied};
}

it("keeps 甲, cancels queued 乙 and offline 丙 once each, leaves the second instance independent",async () => {
  const { f,id,b,agent,other,finish,submit,runs,inbox } = await pair();
  const a = await submit("甲"), second = await submit("乙");
  await submit("二号",other);
  await f.calls.flush();
  await f.calls.flush();
  expect(f.calls.status(b)).toMatchObject({running:1,queued:1});
  f.online.delete("h1");
  const third = await submit("丙");
  await f.service.setServerMode(id,agent,"hand");
  await expect(f.service.setServerMode(id,other,"hand")).rejects.toMatchObject({code:"INVALID_ARGUMENT"});
  const next = await f.restart();
  f.online.add("h1");
  await f.calls.flush();
  await f.calls.flush();
  expect(runs.sort()).toEqual(["二号","甲"]);
  for (const key of [second,third]) {
    expect(f.calls.get("h1",key)?.receipt?.result?.outcome).toBe("cancelled");
    expect(inbox.pending().filter(m => String(m.content).includes(key))).toHaveLength(1);
  }
  finish(a);
  await f.calls.flush();
  await next.setServerMode(id,agent,"agent");
  await f.calls.flush();
  expect(inbox.pending()).toHaveLength(3);
  expect((await next.messages(id)).entries.map(m=>m.kind).sort()).toEqual(["agent","agent","result"]);
  expect(runs).toEqual(["二号","甲"]);
});

it("replays a lost archive receipt before restore, without allocating a session for the other member",async () => {
  const { f,id,b,sessions,archives,submit } = await pair();
  await f.calls.ensure(b);
  await submit("甲");
  await f.calls.flush();
  expect(sessions.size).toBe(1);
  expect((await f.service.get(id))!.members[1].workDir).toBe("/srv/space");
  f.online.delete("h1");
  await f.service.archive(id);
  const next = await f.restart();
  const send = f.peers.request;
  const ids:string[] = [];
  f.peers.request = async (host,p) => {
    const ack = await send(host,p);
    if (p.method === "binding.change" && p.action === "archive" && p.binding.memberId === b.memberId) {
      ids.push(p.requestId);
      if (ids.length === 1) throw new HostError("MAINTENANCE","lost archive receipt");
    }
    return ack;
  };
  f.online.add("h1");
  await f.calls.flush();
  expect(archives).toEqual([true]);
  await next.restore(id);
  await f.calls.flush();
  await f.calls.flush();
  expect(ids).toEqual([ids[0],ids[0]]);
  expect(archives).toEqual([true,false]);
  expect(sessions.size).toBe(1);
  expect(f.calls.changeReceipt(b,ids[0])?.action).toBe("archive");
});

it("keeps input under pressure after lost first receipt, persists the 10 minute deadline and recovers a failed wake", async () => {
  const { f,id,agent,b,submit,tasks,finish,inbox,runs } = await pair();
  const send = f.peers.request;
  let first = true, pressure = true;
  f.peers.request = async (host,p) => {
    if (p.method === "call.lookup" && pressure) { pressure = false; throw new HostError("LIMIT_EXCEEDED","busy"); }
    const ack = await send(host,p);
    if (p.method === "call.submit" && first) { first = false; throw new HostError("MAINTENANCE","lost"); }
    return ack;
  };
  const key = await submit("原文");
  await f.calls.flush();
  await f.calls.flush();
  expect([first,pressure]).toEqual([false,false]);
  expect(f.calls.get("h1",key)?.call?.input).toBe("原文");
  const started = Date.now();
  const clock = vi.spyOn(Date,"now").mockReturnValue(started);
  onTestFinished(() => clock.mockRestore());
  Object.assign(tasks.get(key)!,{state:"approval",approvalIds:["decision"]});
  await f.calls.flush();
  expect(f.calls.status(b)).toMatchObject({approval:1,approvalIds:["decision"]});
  clock.mockReturnValue(started+599999);
  await f.calls.flush();
  expect(inbox.pending()).toHaveLength(0);
  const next = await f.restart();
  clock.mockReturnValue(started+600000);
  await f.calls.flush();
  await f.calls.flush();
  expect(inbox.pending()).toHaveLength(1);
  expect((await next.messages(id)).entries[0].outcome).toBe("approval-wait");
  finish(key);
  vi.mocked(f.runtime.wakeSession).mockRejectedValueOnce(Error("crash before wake"));
  await f.calls.flush();
  expect(f.calls.get("h1",key)?.deliveries[0]).toMatchObject({posted:true,woken:false});
  await f.calls.flush();
  expect(f.calls.get("h1",key)?.deliveries[0].woken).toBe(true);
  expect(runs).toEqual(["原文"]);
  expect(inbox.pending()).toHaveLength(2);
  expect(String(inbox.pending()[1].content)).toContain("甲".repeat(2100)+"结束");
  expect([...next.memberCalls(id)].map(r=>r.receipt?.result?.usage.requests)).toEqual([2]);
  expect((await next.get(id))!.members.find(m=>m.agentId===agent)?.status).toBe("has-result");
  next.markViewed(id,b.memberId);
  expect((await next.get(id))!.members[1].status).toBe("idle");
});

it("releases the Space slot after three typed service errors and stops only the requested call",async () => {
  const {f,id,agent,submit,runs,inbox} = await pair();
  const send = f.peers.request;
  let attempts=0;
  f.peers.request = async (host,p) => {
    if (p.method === "call.submit" && p.call.input === "bad") {
      attempts++;
      throw new HostError("INTERNAL","-32603");
    }
    return send(host,p);
  };
  const bad = await submit("bad");
  for(let n=0;n<5;n++) await f.calls.flush();
  expect(attempts).toBe(3);
  expect(f.calls.get("h1",bad)?.receipt?.result).toMatchObject({outcome:"failed",error:"-32603"});
  const keep = await submit("keep"), stop = await submit("stop");
  expect(await f.service.stopMember(id,agent,stop)).toEqual({callIds:[stop]});
  await f.calls.flush();
  expect(runs).toEqual(["keep"]);
  expect(f.calls.get("h1",keep)?.cancelled).toBe(false);
  expect(inbox.pending()).toHaveLength(1);
});

it("reopens after the result commit before inbox delivery, then accepts only identical panel retries", async () => {
  const { f, id, agent, submit, runs, finish, inbox } = await pair();
  const callId = await submit("one");
  await f.calls.flush();
  finish(callId);
  vi.mocked(f.runtime.open).mockRejectedValueOnce(Error("power loss before delivery"));
  await f.calls.flush();
  expect(inbox.pending()).toHaveLength(0);
  expect(f.calls.get("h1", callId)).toMatchObject({
    receipt: { state: "done" }, deliveries: [{ posted: false, woken: false }],
  });
  const next = await f.restart();
  await f.calls.flush();
  await f.calls.flush();
  expect(await next.sendMember(id, agent, "one", "one")).toEqual({ callId });
  await expect(next.sendMember(id, agent, "changed", "one")).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(runs).toEqual(["one"]);
  expect(inbox.pending()).toHaveLength(1);
  expect((await next.messages(id)).entries).toHaveLength(1);
  expect([...next.memberCalls(id)]).toHaveLength(1);
});

it("deactivates offline bindings, retains their usage, and never redelivers discarded backlog on rejoin", async () => {
  const { f, id, b, agent, submit, finish, runs, inbox } = await pair();
  const key = await submit("completed");
  await f.calls.flush();
  finish(key);
  await f.calls.flush();
  f.online.delete("h1");
  await submit("discard");
  await f.service.removeMember(id, agent);
  expect(f.calls.bindingState(b).inactive).toBe(true);
  const next = await f.restart();
  f.online.add("h1");
  const fresh = await next.addMember(id, { agentId: agent, addedBy: "user" });
  expect(fresh.member.binding!.memberId).not.toBe(b.memberId);
  expect(fresh.member.address?.sessionId).toBeUndefined();
  await next.sendMember(id, agent, "new", "completed");
  await f.calls.flush();
  await f.calls.flush();
  expect(runs).toEqual(["completed", "new"]);
  expect(inbox.pending()).toHaveLength(1);
  expect([...next.memberCalls(id)].find(r => r.callId === key)?.receipt?.result?.usage.requests).toBe(2);
});

it("persists only the permission and version enforced by the executor, rejects stale changes", async () => {
  const { f, id, b, agent } = await pair();
  await f.calls.ensure(b);
  const receipt = await f.service.setMemberPermission(id, agent, "full-access", 0);
  expect(receipt).toEqual({ permissionMode: "default", version: 1 });
  const next = await f.restart();
  expect((await next.get(id))!.members[1]).toMatchObject({ permissionMode: "default", permissionVersion: 1 });
  expect(await next.setMemberPermission(id, agent, "full-access", 0)).toEqual({ ...receipt, stale: true });
});

it("resumes only the unwoken recipient of a mixed local and remote letter after restart", async () => {
  const { f, id, b, agent, runs } = await pair();
  const local = f.detail.space.members[0]!;
  const coordinator = f.detail.space.coordinator.sessionId;
  const letter = {
    kind: "agent" as const, spaceId: id, from: { kind: "user" as const },
    to: [{ kind: "agent" as const, agentId: local.agentId }, { kind: "agent" as const, agentId: agent },
      { kind: "coordinator" as const }], text: "正文".repeat(200),
  };
  const wake = vi.mocked(f.runtime.wakeSession);
  wake.mockImplementationOnce(wake.getMockImplementation()!).mockRejectedValueOnce(Error("lost power"));
  await expect(f.service.deliver(letter, "mixed")).rejects.toThrow("lost power");
  expect(f.runs.get(local.sessionId)).toBe(1);
  expect(f.runs.get(coordinator)).toBeUndefined();
  const next = await f.restart();
  expect(f.runs.get(coordinator)).toBe(1);
  await next.deliver(letter, "mixed");
  await f.calls.flush();
  for (const sid of [local.sessionId, coordinator]) {
    const mail = new MainAgentInbox(await f.runtime.open(sid)).pending();
    expect(mail).toHaveLength(1);
    expect(String(mail[0].content)).toContain(letter.text);
    expect(f.runs.get(sid)).toBe(1);
  }
  expect(f.calls.page(b)).toHaveLength(1);
  expect(runs).toEqual([letter.text]);
  expect((await next.messages(id)).entries).toHaveLength(1);
});

it("updates every binding before first use and rejects a reverse archive before changing any state", async () => {
  const { f, id, sessions } = await pair();
  const record = await f.service.update(id, { memberPermission: "full-access" });
  expect(record.members.map(m => [m.permissionMode, m.permissionVersion])).toEqual([
    ["full-access", 1], ["full-access", 1], ["full-access", 1],
  ]);
  expect(sessions.size).toBe(0);
  Object.assign(f.peers.identity("h1")!, { direction: "initiator" });
  await expect(f.service.archive(id)).rejects.toMatchObject({code:"CONFLICT"});
  expect((await f.service.get(id))!.space.state).toBe("active");
  expect(f.calls.bindingState(record.members[1].binding!).archived).toBe(false);
});

it("reports an offline bulk downgrade without publishing success or retrying it on reconnect", async () => {
  const { f, id, b, agent, applied } = await pair("full-access");
  await f.calls.ensure(b);
  await f.service.setMemberPermission(id, agent, "full-access", 0);
  const before = f.peers.request;
  f.online.delete("h1");
  f.peers.request = async () => { throw new HostError("MAINTENANCE", "Peer disconnected"); };
  await expect(f.service.update(id, { memberPermission: "default" })).rejects.toMatchObject({ kind: "MAINTENANCE" });
  const next = await f.restart();
  f.peers.request = before;
  f.online.add("h1");
  await f.calls.flush();
  expect((await next.get(id))!.space.memberPermission).toBe("auto-review");
  expect(applied).toEqual(["full-access"]);
  await next.update(id, { memberPermission: "default" });
  expect(applied).toEqual(["full-access", "default"]);
});

it("rejects old presets and tightens every unsent letter across restart and session allocation", async () => {
  const { f, id, b, agent, submit, finish, applied, sessions } = await pair("full-access");
  const first = await f.service.setMemberPermission(id, agent, "full-access", 0);
  f.online.delete("h1");
  const a = await submit("a"), second = await submit("b");
  const lower = await f.service.setMemberPermission(id, agent, "default", first.version);
  expect(lower).toEqual({ permissionMode: "default", version: 2 });
  const next = await f.restart();
  expect(await next.setMemberPermission(id, agent, "full-access", 0)).toEqual({ ...lower, stale: true });
  expect(sessions.size).toBe(0);
  f.online.add("h1");
  await f.calls.flush();
  finish(a);
  await f.calls.flush();
  await f.calls.flush();
  expect(applied).toEqual(["default", "default"]);
  expect(f.calls.get("h1", second)?.receipt?.taskId).toBeTruthy();
  expect(await next.setMemberPermission(id, agent, "auto-review", 2)).toEqual({ permissionMode: "auto-review", version: 3 });
  expect(f.calls.permission(b)?.version).toBe(1);
  expect(await next.setMemberPermission(id, agent, "full-access", 1)).toEqual({ permissionMode: "auto-review", version: 3, stale: true });
});

it("looks up the live call and applies the downgrade while its first ACK is held", async () => {
  const { f, id, agent, submit, applied } = await pair("full-access");
  const preset = await f.service.setMemberPermission(id, agent, "full-access", 0);
  const before = f.peers.request;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  f.peers.request = async (host, p) => {
    const result = await before(host, p);
    if (p.method === "call.submit") await gate;
    return result;
  };
  const key = await submit("live");
  const pump = f.calls.flush();
  try {
    await vi.waitFor(() => expect(applied).toEqual(["full-access"]));
    expect(f.calls.get("h1", key)?.receipt).toBeUndefined();
    expect(await f.service.setMemberPermission(id, agent, "default", preset.version))
      .toEqual({ permissionMode: "default", version: 2 });
    expect(applied).toEqual(["full-access", "default"]);
  } finally { release(); await pump; }
  expect((await f.service.get(id))!.members[1].permissionMode).toBe("default");
});

it("lets a retained approval send a file before the next running progress arrives", async () => {
  const { f, id, agent, b, submit, tasks } = await pair();
  const key = await submit("read");
  await f.calls.flush();
  Object.assign(tasks.get(key)!, { state: "approval", approvalIds: ["ask"] });
  await f.calls.flush();
  await f.service.setServerMode(id, agent, "hand");
  await f.calls.flush();
  expect(f.calls.get("h1", key)).toMatchObject({ kept: true, receipt: { state: "approval" } });
  Object.assign(tasks.get(key)!, { state: "running", approvalIds: [] });
  const file = { binding: b, sessionId: f.calls.address(b).sessionId!, deliveryId: "delivery",
    name: "proof.txt", size: 1, sha256: createHash("sha256").update("x").digest("hex"),
    chunks: (async function* () { yield Buffer.from("x"); })() };
  await expect(f.service.receiveServerFile({ ...file, callId: "other" })).rejects.toMatchObject({ code: "SERVER_IS_HAND" });
  await f.service.receiveServerFile({ ...file, callId: key });
  expect(await f.service.library(id)).toHaveLength(1);
});

it("does not wake group recipients twice when restoring a Space with pending mail", async () => {
  const { f, id } = await pair();
  const local = f.detail.space.members[0]!;
  const coordinator = f.detail.space.coordinator.sessionId;
  const letter = {
    kind: "agent" as const, spaceId: id, from: { kind: "user" as const },
    to: [{ kind: "agent" as const, agentId: local.agentId }, { kind: "coordinator" as const }],
    text: "归档前的群发信",
  };
  vi.mocked(f.runtime.wakeSession).mockRejectedValueOnce(Error("lost power"));
  await expect(f.service.deliver(letter, "archived")).rejects.toThrow("lost power");
  await f.service.archive(id);
  const next = await f.restart();
  expect(f.runs.size).toBe(0);
  await next.restore(id);
  await next.deliver(letter, "archived");
  for (const sid of [local.sessionId, coordinator]) {
    const mail = new MainAgentInbox(await f.runtime.open(sid)).pending();
    expect(mail).toHaveLength(1);
    expect(String(mail[0].content)).toContain(letter.text);
    expect(f.runs.get(sid)).toBe(1);
  }
  expect((await next.messages(id)).entries).toHaveLength(1);
});
