import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remoteSubmissionCodec, createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { OFFLINE_MESSAGE, abandonInterruptedRemoteTurn, interruptedRemoteTurnOf, isMemberRemoteSessionId, remoteSessionIdFor, remoteSessionOf, runRemoteTurn, type RemoteLiveEvent, type RemoteSession, type RemoteTurnInput } from "../index.js";
import { FakeServer } from "./fake-server.js";
import { confirmStop } from "../stop.js";

const dirs: string[] = [];
let root = "";
let store: SessionStore;
let storage: JsonlSessionStorage;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rr-"));
  dirs.push(root);
  const registry = createCoreCodecRegistry();
  registry.register(remoteSubmissionCodec);
  storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "rr", registry });
  store = new SessionStore({ registry }, storage);
});
afterEach(async () => {
  await storage.close();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function newSession(): Promise<RemoteSession> {
  return store.create({
    sessionId: `ses-${++counter}`, createdAt: new Date().toISOString(), cwd: root, lineage: null,
    createdWith: { profileId: "test", presetId: "actspace.main", agentFormId: "actspace.main", agentFormVersion: 1, agentCompositionDigest: "x", agentMembers: [], initialAgentMode: "agent", runtimeContractVersion: "actspace.runtime.v2", manifestDigest: "x", plugins: [], codecSetDigest: store.options.registry.digest, },
  } as never);
}

const tick = (ms = 5) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean, label: string, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) { if (Date.now() - start > ms) throw new Error(`timeout: ${label}`); await tick(); }
}

type Setup = Partial<Pick<RemoteTurnInput, "wake" | "signal" | "supplements" | "approval" | "content" | "cancelWaitMs" | "prompt">> & { readonly session?: RemoteSession; readonly runId?: string };
function start(server: FakeServer, setup: Setup = {}) {
  const live: RemoteLiveEvent[] = [];
  const sessionPromise = setup.session ? Promise.resolve(setup.session) : newSession();
  const result = sessionPromise.then((session) => runRemoteTurn({
    session, port: server, hostId: server.hostId, hostName: "测试服", agentRunId: setup.runId ?? "run-1", messageId: "msg-1",
    content: setup.content ?? "hello", wake: setup.wake ?? false, signal: setup.signal ?? new AbortController().signal, cwd: root, agentId: "agt_srv_host-1",
    space: { spaceId: "sp-1", spaceName: "My Space" }, permissionMode: () => "default", pollMs: 10, cancelWaitMs: setup.cancelWaitMs ?? 80,
    live: (event) => live.push(event),
    ...(setup.supplements ? { supplements: setup.supplements } : {}),
    ...(setup.approval ? { approval: setup.approval } : {}),
    ...(setup.prompt ? { prompt: setup.prompt } : {}),
  }));
  return { live, result, session: sessionPromise };
}
const types = (events: readonly { type: string }[]) => events.map((event) => event.type);
async function inspect(session: RemoteSession) {
  await session.flush();
  return store.inspect(session.header.sessionId);
}
const submits = (server: FakeServer) => server.calls.filter((call) => call.method === "tasks.submit");

describe("remote runner", () => {
  it("runs the eight steps: connect, create, submit, mirror steps in local format, finish", async () => {
    const server = new FakeServer();
    const { result, session, live } = start(server, { prompt: async () => ({ system: "SYS", notices: "N" }) });
    await until(() => submits(server).length === 1, "submit");
    // 第一次：服务器上建会话，编号固定，带 Space；权限模式在提交前带过去。
    const create = server.calls.find((call) => call.method === "sessions.create")!;
    expect(create.params).toMatchObject({ sessionId: remoteSessionIdFor((await session).header.sessionId), workspaceId: "ws-1", spaceMember: { spaceId: "sp-1", spaceName: "My Space" } });
    expect(isMemberRemoteSessionId(String(create.params.sessionId))).toBe(true);
    expect(server.calls.findIndex((call) => call.method === "sessions.update")).toBeLessThan(server.calls.findIndex((call) => call.method === "tasks.submit"));
    // 提交带这一轮编号（断线重发不重复）和 Space 上下文，不放进内容。
    expect(submits(server)[0]!.params).toMatchObject({ submissionId: "run-1", content: "hello", agentRunId: "run-1", spaceContext: { system: "SYS", notices: "N" } });
    server.step(1, { call: { id: "c1", name: "bash" }, text: "looking" });
    server.step(2, { text: "done here" });
    server.finish("t1", "completed", { finalText: "done here" });
    const outcome = await result;
    expect(outcome).toMatchObject({ reason: "completed", steps: 2, finalText: "done here" });
    const inspected = await inspect(await session);
    expect(inspected.validation).not.toBeNull();
    expect(inspected.accessState).not.toBe("corrupt");
    const order = types(inspected.events);
    expect(order[0]).toBe("turn/start");
    expect(order[1]).toBe("user/message");
    expect(order.at(-1)).toBe("turn/end");
    expect(order).not.toContain("request/system-prompt");
    expect(order).not.toContain("request/tools");
    expect(order.filter((type) => type === "step/start")).toHaveLength(2);
    expect(order.filter((type) => type === "tool/result")).toHaveLength(1);
    const headers = inspected.events.filter((event) => event.type === "request/header").map((event) => event.data as { remote?: { hostId: string; sessionId: string }; model: string });
    expect(headers[0]!.remote).toEqual({ hostId: "host-1", sessionId: String(create.params.sessionId) });
    expect(headers[0]!.model).toBe("srv-model");
    // 请求详情留在服务器：本机的上下文快照是空的。
    expect(inspected.events.find((event) => event.type === "request/context")!.data).toMatchObject({ snapshot: {} });
    const localTurn = (inspected.events.find((event) => event.type === "turn/start")!.data as { turnId: string }).turnId;
    for (const event of inspected.events.filter((item) => ["step/start", "assistant/message", "request/header", "step/end"].includes(item.type))) expect((event.data as { turnId: string }).turnId).toBe(localTurn);
    expect(live.some((event) => event.kind === "tool-finished" && event.callId === "c1")).toBe(true);
    expect(live.at(-1)).toMatchObject({ kind: "run-state", message: "completed" });
    // 续接：下一轮从最近一条 header 读回服务器会话。
    expect(remoteSessionOf(await session)).toEqual({ hostId: "host-1", sessionId: String(create.params.sessionId) });
  });

  it("ends at once when the server is offline: user input is recorded, letters stay in the inbox", async () => {
    const server = new FakeServer();
    server.setState("offline");
    const user = start(server);
    expect(await user.result).toMatchObject({ reason: "failed", error: OFFLINE_MESSAGE, steps: 0 });
    const inspected = await inspect(await user.session);
    expect(types(inspected.events)).toEqual(["turn/start", "user/message", "turn/end"]);
    expect((inspected.events[2]!.data as { failure: { code: string } }).failure.code).toBe("SERVER_OFFLINE");
    expect(server.calls).toHaveLength(0);
    // 被叫醒的一轮连不上：不取信、不写记录。
    const session = await newSession();
    const woke = await runRemoteTurn({ session, port: server, hostId: "host-1", agentRunId: "r", messageId: "m", content: { kind: "background-wake" } as never, wake: true, signal: new AbortController().signal, cwd: root, permissionMode: () => "default" });
    expect(woke.reason).toBe("completed");
  });

  it("does not claim letters when a wake finds the server offline", async () => {
    const server = new FakeServer();
    const session = await newSession();
    // 信箱里有一封能叫醒的信。
    const { MainAgentInbox } = await import("@actspace/agent");
    const inbox = new MainAgentInbox(session);
    await inbox.enqueue({ messageId: "m1", content: "<agent_message from=a>hi</agent_message>", target: "next-step", source: "agent-message" } as never).catch(() => undefined);
    server.setState("offline");
    const pendingIds = inbox.pending().map((item) => item.messageId);
    const outcome = await runRemoteTurn({ session, port: server, hostId: "host-1", agentRunId: "r", messageId: "m", content: "", wake: true, signal: new AbortController().signal, cwd: root, permissionMode: () => "default" });
    if (inbox.hasPendingNotifications()) {
      expect(outcome.reason).toBe("failed");
      expect(pendingIds.length).toBeGreaterThan(0);
      expect(inbox.pending().map((item) => item.messageId)).toEqual(pendingIds);
      expect(types((await inspect(session)).events)).not.toContain("turn/start");
    } else expect(outcome.reason).toBe("completed");
  });

  it.each([true, false])("keeps insert identity when a receipt is lost (accepted %s)", async accepted => {
    const server = new FakeServer();
    let armed = false, lost = false;
    const supplements = { has: () => armed, claim: async () => { armed = false; return [{ id: "extra", content: "EXTRA" }]; } };
    server.handler = call => {
      if (call.method !== "tasks.submit" || call.params.content !== "EXTRA" || lost) return;
      lost = true;
      if (accepted) server.tasks.tasks.push({ taskId: "t2", submissionId: String(call.params.submissionId),
        state: "claimed", continuationOf: null, content: "EXTRA", acceptedSeq: 1, targetRunId: null, runId: "run-t1" });
      throw new Error("lost insert receipt");
    };
    const { result, session } = start(server, { runId: "run2", supplements });
    await until(() => submits(server).length === 1, "submit");
    server.running("t1");
    armed = true;
    server.step(1, { call: { id: "c1", name: "bash" } });
    await until(() => server.calls.some(call => call.params.op === "designate"), "insert after reconnect");
    const requests = submits(server).slice(1).map(c => [c.params.submissionId, c.params.content]);
    expect(requests).toEqual(Array(accepted ? 1 : 2).fill(["run2:in:1", "EXTRA"]));
    server.finish("t2", "completed");
    server.finish("t1", "completed");
    expect((await result).reason).toBe("completed");
    expect((await inspect(await session)).events.filter(e => e.type === remoteSubmissionCodec.type)).toHaveLength(2);
  });

  it("inserts between steps: submit, then designate to the running remote turn", async () => {
    const server = new FakeServer();
    let claimed = 0;
    const supplements = { has: () => claimed === 0, claim: async () => { claimed++; return [{ id: "sup-1", content: "also do X" }]; } };
    // 第一次 claim 发生在取输入阶段：让它在两步之间才有东西。
    let armed = false;
    const gated = { has: () => armed && claimed === 0, claim: supplements.claim };
    const { result } = start(server, { supplements: gated });
    await until(() => submits(server).length === 1, "submit");
    server.running("t1");
    server.step(1, { call: { id: "c1", name: "bash" } });
    armed = true;
    server.step(2, { call: { id: "c2", name: "bash" } });
    await until(() => submits(server).length === 2, "insert submit");
    expect(submits(server)[1]!.params.content).toBe("also do X");
    await until(() => server.calls.some((call) => call.method === "tasks.command" && call.params.op === "designate"), "designate");
    const designate = server.calls.find((call) => call.method === "tasks.command" && call.params.op === "designate")!;
    expect(designate.params).toMatchObject({ taskId: "t2", runId: "run-t1" });
    server.step(3, { text: "ok" });
    server.finish("t1", "completed", { finalText: "ok" });
    // 插入的任务也要到终态，这一轮才算结束。
    await tick(50);
    server.finish("t2", "completed", { finalText: "ok" });
    const outcome = await result;
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ reason: "completed", steps: 3 });
  });

  it("keeps waiting while offline and backfills without duplicates after reconnect", async () => {
    const server = new FakeServer();
    const { result, session } = start(server);
    await until(() => submits(server).length === 1, "submit");
    server.step(1, { call: { id: "c1", name: "bash" } });
    await until(() => server.events.length >= 7, "events");
    await tick(30);
    server.setState("offline");
    // 断线期间服务器做完了：事件只进日志，不推送。
    server.step(2, { text: "while away", silent: true });
    server.finish("t1", "completed", { finalText: "while away" });
    await tick(50);
    server.setState("connected");
    expect(await result).toMatchObject({ reason: "completed", steps: 2, finalText: "while away" });
    const inspected = await inspect(await session);
    const order = types(inspected.events);
    expect(order.filter((type) => type === "step/start")).toHaveLength(2);
    expect(order.filter((type) => type === "assistant/message")).toHaveLength(2);
    expect(order.filter((type) => type === "tool/call")).toHaveLength(1);
    expect(order.filter((type) => type === "tool/result")).toHaveLength(1);
    expect(inspected.validation).not.toBeNull();
    // 重连后订阅了新的订阅号。
    expect(server.calls.filter((call) => call.method === "sessions.observe")).toHaveLength(2);
  });

  it("pages back when the window does not reach the cursor", async () => {
    const server = new FakeServer();
    server.pageSize = 3;
    const { result, session } = start(server);
    await until(() => submits(server).length === 1, "submit");
    server.setState("offline");
    server.step(1, { call: { id: "c1", name: "bash" }, silent: true });
    server.step(2, { text: "t", silent: true });
    server.finish("t1", "completed", { finalText: "t" });
    server.setState("connected");
    expect(await result).toMatchObject({ reason: "completed", steps: 2 });
    const order = types((await inspect(await session)).events);
    expect(order.filter((type) => type === "step/start")).toHaveLength(2);
    expect(order.filter((type) => type === "tool/result")).toHaveLength(1);
  });

  it("mirrors a server approval through the local broker with the server tag, and forwards the decision", async () => {
    const server = new FakeServer();
    const brokered: ApprovalRequest[] = [];
    let release!: (decision: ApprovalDecision) => void;
    const approval = { broker: (request: ApprovalRequest) => { brokered.push(request); return new Promise<ApprovalDecision>((resolve) => { release = resolve; }); } };
    const { result, session } = start(server, { approval });
    await until(() => submits(server).length === 1, "submit");
    server.step(1, { call: { id: "c1", name: "bash" }, silent: true });
    // 没有结果的调用：先让审批请求出现。
    server.events.splice(server.events.findIndex((event) => event.type === "tool/result"), 1);
    const resend = server.events.splice(0);
    for (const event of resend) server.events.push(event);
    server.push("permission/asked", { schemaVersion: 1, requestId: "ap-1", callId: "c1", sessionId: "spm", agentRunId: "rr", agentId: "main:spm", pluginId: "tool-shell", toolName: "bash", definitionDigest: "d", normalizedArgsDigest: "n", reasons: [{ code: "X", message: "run ls", risk: "low" }], resources: [], grantSuggestions: [{ id: "g" }], supportedLifetimes: ["once", "session"], requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() });
    await until(() => brokered.length === 1, "broker");
    expect(brokered[0]).toMatchObject({ requestId: "ap-1", sessionId: (await session).header.sessionId, origin: { serverId: "host-1", serverName: "测试服", tool: "bash" }, supportedLifetimes: ["once"], grantSuggestions: [] });
    release({ requestId: "ap-1", kind: "once", decidedAt: new Date().toISOString() });
    await until(() => server.calls.some((call) => call.method === "approvals.decide"), "decide");
    expect(server.calls.find((call) => call.method === "approvals.decide")!.params).toMatchObject({ requestId: "ap-1", kind: "once" });
    // 服务器写了「已决定」后，本机照写一条。
    server.push("permission/decided", { requestId: "ap-1", kind: "once", decidedAt: new Date().toISOString() });
    server.push("tool/result", { callId: "c1", pluginId: "tool-shell", name: "bash", status: "completed", summary: "ls", modelOutput: [], detail: [], artifacts: [], failure: null, renderer: null }, { surface: { kind: "append" } });
    server.push("step/end", { turnId: "rt", stepId: "st-1", reason: "tool-use" });
    server.finish("t1", "completed", { finalText: "" });
    await result;
    const inspected = await inspect(await session);
    const asked = inspected.events.filter((event) => event.type === "permission/asked");
    const decided = inspected.events.filter((event) => event.type === "permission/decided");
    expect(asked).toHaveLength(1);
    expect(decided).toHaveLength(1);
    expect((asked[0]!.data as { sessionId: string }).sessionId).toBe((await session).header.sessionId);
  });

  it("waits for a late insert after the primary is cancelled, then confirms a lost cancel receipt", async () => {
    let checks = 0;
    const ids: unknown[] = [];
    const primary = { hostId: "server", sessionId: "session", submissionId: "run1", content: "ORIGINAL", cursor: 0, turnId: "t" };
    const target = { primary, inserts: [{ ...primary, submissionId: "run2:in:2", content: "EXTRA" }] };
    const accepted = await confirmStop({ status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {},
      async call(_, method, params) {
        expect(method).toBe("tasks.command");
        if (params.op === "cancel") {
          ids.push([params.taskId, params.revision]);
          throw new Error("lost cancel receipt");
        }
        expect(params.op).toBe("snapshot");
        checks++;
        return { snapshot: { revision: checks, runs: [], tasks: [
          { taskId: "a", submissionId: "run1", state: "cancelled" },
          ...(checks === 1 ? [] : [{ taskId: "b", submissionId: "run2:in:2", state: checks === 2 ? "pending" : "cancelled" }]),
        ] } };
      },
    }, target, 200, 1);
    expect(accepted).toBe(true);
    expect(checks).toBe(3);
    expect(ids).toEqual([["b", 2]]);
  });

  it("shares an in-flight stop across plugin copies and releases it for retry", async () => {
    vi.resetModules();
    const copy = await import("../stop.js");
    expect(copy.confirmStop).not.toBe(confirmStop);
    const primary = { hostId: "server", sessionId: "session", submissionId: "run1", content: "ORIGINAL", cursor: 0, turnId: "t" };
    const target = { primary, inserts: [] };
    let queries = 0;
    const port: Parameters<typeof confirmStop>[0] = {
      status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {},
      async call() {
        if (++queries === 1) throw Object.assign(new Error("rejected"), { kind: "FORBIDDEN" });
        return { snapshot: { tasks: [{ taskId: "a", submissionId: "run1", state: "cancelled" }], runs: [] } };
      },
    };
    const results = await Promise.allSettled([confirmStop(port, target, 200, 1), copy.confirmStop(port, target, 200, 1)]);
    expect(queries).toBe(1);
    expect(results.map(item => item.status)).toEqual(["rejected", "rejected"]);
    expect(await copy.confirmStop(port, target, 200, 1)).toBe(true);
    expect(queries).toBe(2);
  });

  it("bounds a stalled snapshot and never sends a delayed stop after expiry", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const calls: unknown[] = [];
    const primary = { hostId: "server", sessionId: "session", submissionId: "run1", content: "ORIGINAL", cursor: 0, turnId: "t" };
    const check = confirmStop({ status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {},
      async call(_, __, params) {
        calls.push(params.op);
        await gate;
        return { snapshot: { tasks: [{ taskId: "a", submissionId: "run1", state: "pending" }], runs: [] } };
      },
    }, { primary, inserts: [] }, 10, 1);
    const timer = setTimeout(release, 100);
    try {
      expect(await check).toBe(false);
      release();
      await tick();
      expect(calls).toEqual(["snapshot"]);
    } finally { clearTimeout(timer); release(); }
  });

  it("retries a lost stop until the target is confirmed cancelled", async () => {
    const server = new FakeServer();
    const controller = new AbortController();
    const { result } = start(server, { signal: controller.signal, cancelWaitMs: 200 });
    await until(() => submits(server).length === 1, "submit");
    server.running("t1");
    let attempts = 0;
    server.handler = ({params}) => {
      if (params.op !== "stop") return;
      if (++attempts === 1) throw new Error("lost stop");
      server.finish("t1", "cancelled");
    };
    controller.abort();
    expect((await result).reason).toBe("aborted");
    expect(attempts).toBe(2);
  });

  it("stops the remote turn and reports failure when the server does not confirm in time", async () => {
    const server = new FakeServer();
    const controller = new AbortController();
    const { result, session } = start(server, { signal: controller.signal });
    await until(() => submits(server).length === 1, "submit");
    server.running("t1");
    server.step(1, { call: { id: "c1", name: "bash" } });
    controller.abort();
    const outcome = await result;
    expect(outcome.reason).toBe("failed");
    const stop = server.calls.find((call) => call.method === "tasks.command" && call.params.op === "stop");
    expect(stop?.params).toMatchObject({ runId: "run-t1" });
    const inspected = await inspect(await session);
    expect(types(inspected.events).at(-1)).toBe("turn/end");
    expect((inspected.events.at(-1)!.data as { reason: string }).reason).toBe("failed");
    expect(inspected.validation).not.toBeNull();
  });

  it("fails with the server's message when the remote turn fails", async () => {
    const server = new FakeServer();
    const { result } = start(server);
    await until(() => submits(server).length === 1, "submit");
    server.step(1, { text: "partial" });
    server.finish("t1", "failed", { error: "model down\nstack" });
    expect(await result).toMatchObject({ reason: "failed", error: "model down" });
  });

  describe("restart recovery", () => {
    /** 第一轮跑到抄完第 1 步，电脑退出（host-shutdown）：服务器那一轮不取消，本机记「被打断」。 */
    async function interruptedFirstTurn(server: FakeServer) {
      const controller = new AbortController();
      const first = start(server, { signal: controller.signal, runId: "run-1" });
      await until(() => submits(server).length === 1, "submit");
      server.running("t1");
      server.step(1, { call: { id: "c1", name: "bash" }, text: "looking" });
      await until(() => first.live.some((event) => event.kind === "tool-finished"), "step 1 mirrored");
      controller.abort("host-shutdown");
      const outcome = await first.result;
      const session = await first.session;
      return { outcome, session };
    }

    it("does not renumber run2:in:2 after reattaching run1 and losing its insert receipt", async () => {
      const server = new FakeServer();
      const controller = new AbortController();
      const original = start(server, { signal: controller.signal, runId: "run1", content: "ORIGINAL" });
      await until(() => submits(server).length === 1, "primary");
      server.running("t1");
      controller.abort("host-shutdown");
      await original.result;
      const session = await original.session;
      let armed = true;
      server.handler = ({ method, params }) => {
        if (method !== "tasks.submit") return;
        server.tasks.tasks.push({ taskId: "t2", submissionId: String(params.submissionId),
          state: "claimed", continuationOf: null, content: "EXTRA", acceptedSeq: 1, targetRunId: null, runId: "run-t1" });
        throw new Error("lost insert receipt");
      };
      const after = new AbortController();
      const resumed = start(server, { session, runId: "run2", wake: true, signal: after.signal, supplements: {
        has: () => armed, claim: async () => { armed = false; return [{ id: "extra", content: "EXTRA" }]; },
      } });
      await until(() => server.calls.some(c => c.params.op === "designate"), "snapshot contains insert");
      after.abort("host-shutdown");
      await resumed.result;
      const final = start(server, { session, runId: "run3", wake: true });
      await until(() => server.calls.filter(c => c.params.op === "designate").length === 2, "reattach both");
      server.finish("t1", "completed");
      server.finish("t2", "completed");
      expect((await final.result).reason).toBe("completed");
      expect(submits(server).map(c => [c.params.submissionId, c.params.content])).toEqual([["run1", "ORIGINAL"], ["run2:in:2", "EXTRA"]]);
    });

    it("recovers a lost submit acknowledgement before any step and follows the server restart chain", async () => {
      const server = new FakeServer();
      let dropped = false;
      server.handler = call => {
        if (call.method === "tasks.submit" && !dropped) {
          dropped = true;
          server.tasks.tasks.push({ taskId:"a",submissionId:"run-1",state:"interrupted",continuationOf:null,content:"hello",acceptedSeq:1,targetRunId:null,runId:"old" },
            { taskId:"b",submissionId:"restart:old",state:"claimed",continuationOf:"a",content:{kind:"background-wake"},acceptedSeq:2,targetRunId:null,runId:"new" });
          throw new Error("lost acknowledgement");
        }
      };
      const first = start(server, {runId:"run-1"});
      await until(() => server.calls.filter(call => call.method === "sessions.observe").length === 2, "observe after lost acknowledgement");
      server.finish("b","completed",{finalText:"continued"});
      expect(await first.result).toMatchObject({reason:"completed",finalText:"continued"});
      expect(submits(server)).toHaveLength(1);
      const log = await inspect(await first.session);
      expect(log.events.find(event => event.type === remoteSubmissionCodec.type)?.data).toMatchObject({submissionId:"run-1",hostId:"host-1"});
    });

    it("leaves the server turn running on quit and records the local turn as interrupted", async () => {
      const server = new FakeServer();
      const { outcome, session } = await interruptedFirstTurn(server);
      expect(outcome.reason).toBe("aborted");
      expect(server.calls.some((call) => call.method === "tasks.command" && call.params.op === "stop")).toBe(false);
      const inspected = await inspect(session);
      expect((inspected.events.at(-1)!.data as { reason: string }).reason).toBe("interrupted");
      expect(inspected.validation).not.toBeNull();
    });

    it("keeps observing the same server turn after restart while it is still running, and notifies when it ends", async () => {
      const server = new FakeServer();
      const { session } = await interruptedFirstTurn(server);
      const before = submits(server).length;
      const second = start(server, { session, wake: true, runId: "run-2" });
      await until(() => server.calls.filter((call) => call.method === "sessions.observe").length === 2, "observe again");
      // 没有重新提交，也没有取消。
      expect(submits(server)).toHaveLength(before);
      server.step(2, { text: "all done" });
      server.finish("t1", "completed", { finalText: "all done" });
      const outcome = await second.result;
      expect(outcome).toMatchObject({ reason: "completed", finalText: "all done", steps: 1 });
      const inspected = await inspect(session);
      expect(inspected.validation).not.toBeNull();
      const stepIds = inspected.events.filter((event) => event.type === "step/start").map((event) => (event.data as { stepId: string }).stepId);
      expect(stepIds).toEqual(["st-1", "st-2"]);
      expect((inspected.events.at(-1)!.data as { reason: string }).reason).toBe("completed");
      // 第 1 步的结果只写一次，没有在重启后重复。
      expect(inspected.events.filter((event) => event.type === "tool/result" && (event.data as { callId: string }).callId === "c1")).toHaveLength(1);
    });

    it("copies what the server did while the computer was off when the turn already finished", async () => {
      const server = new FakeServer();
      const { session } = await interruptedFirstTurn(server);
      server.step(2, { text: "finished while off", silent: true });
      server.finish("t1", "completed", { finalText: "finished while off" });
      const second = start(server, { session, wake: true, runId: "run-2" });
      const outcome = await second.result;
      expect(outcome).toMatchObject({ reason: "completed", finalText: "finished while off" });
      const inspected = await inspect(session);
      expect(inspected.validation).not.toBeNull();
      expect(inspected.events.filter((event) => event.type === "assistant/message").map((event) => (event.data as { messageId: string }).messageId)).toEqual(["ms-1", "ms-2"]);
      expect(submits(server)).toHaveLength(1);
    });

    it("does not resume a turn that ended normally; a wake with no letters stays a no-op", async () => {
      const server = new FakeServer();
      const first = start(server);
      await until(() => submits(server).length === 1, "submit");
      server.step(1, { text: "done" });
      server.finish("t1", "completed", { finalText: "done" });
      await first.result;
      const observes = server.calls.filter((call) => call.method === "sessions.observe").length;
      const second = await start(server, { session: await first.session, wake: true, runId: "run-2" }).result;
      expect(second).toMatchObject({ reason: "completed", steps: 0 });
      expect(server.calls.filter((call) => call.method === "sessions.observe")).toHaveLength(observes);
    });

    it("closes an interrupted turn for a member that became a hand, so it is not woken again", async () => {
      const server = new FakeServer();
      const { session } = await interruptedFirstTurn(server);
      expect(interruptedRemoteTurnOf(session)).toBeDefined();
      await abandonInterruptedRemoteTurn(session, "run-2");
      expect(interruptedRemoteTurnOf(session)).toBeUndefined();
      expect((await inspect(session)).validation).not.toBeNull();
    });

    it("resubmits only after confirmed absence with exactly the original identifiers", async () => {
      const server = new FakeServer();
      const { session } = await interruptedFirstTurn(server);
      server.tasks.tasks.length = 0;
      const second = start(server, { session, wake: true, runId: "run-2" });
      await until(() => submits(server).length === 2, "resubmit after observed absence");
      expect(submits(server)[1]?.params).toEqual(submits(server)[0]?.params);
      server.finish("t2", "completed", { finalText: "received" });
      expect(await second.result).toMatchObject({ reason: "completed", finalText: "received" });
      const third = await start(server, { session, wake: true, runId: "run-3" }).result;
      expect(third).toMatchObject({ reason: "completed", steps: 0 });
    });
  });
});
