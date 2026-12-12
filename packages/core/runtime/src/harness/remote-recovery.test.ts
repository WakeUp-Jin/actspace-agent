import { expect, it } from "vitest";
import { AgentApplication, AgentService, TaskLedger, taskCodecs, type RunFactory } from "@actspace/agent-service";
import { createCordisRoot } from "@actspace/cordis-adapter";
import { AgentScope } from "@actspace/scope";
import { MainAgentInbox } from "@actspace/agent";
import { createCoreCodecRegistry, createSessionHeader, remoteSubmissionCodec } from "@actspace/session-journal";
import { applySessionRecovery, SessionHandle } from "@actspace/session-persistence";
import { coreEvent, type TaskRecord } from "@actspace/shared/runtime-v2";
import { interruptedRemoteTurnOf, reconcileRemoteStops, runRemoteTurn, type RemoteServerPort } from "@actspace/remote-runner";

const harness = { harnessId: "main", generationId: "g", revision: 1 };
const sessionId = "proxy";
function fresh() {
  const registry = createCoreCodecRegistry();
  for (const codec of taskCodecs) registry.register(codec);
  return SessionHandle.createEphemeral({ registry, header: createSessionHeader({ sessionId, createdAt: new Date().toISOString(),
    lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }) });
}

async function sequence(twoInserts = false) {
  const session = fresh();
  const ledger = await TaskLedger.open(session);
  const first = (await ledger.submit("original", "ORIGINAL")).task;
  await ledger.start(first.taskId, "run1", harness, {});
  const turnId = "turn1";
  await session.append(coreEvent("turn/start", { turnId, agentRunId: "run1", mode: "agent", modeRevision: 0 }));
  const intent = (submissionId: string, content: string) => session.append({
    type: remoteSubmissionCodec.type, eventVersion: 1, source: { ownerPluginId: "actspace.agent-service" },
    data: { turnId, hostId: "server", sessionId: "spm-proxy", cursor: 0, submissionId, content }, surface: null,
  });
  await intent("run1", "ORIGINAL");
  const extra = (await ledger.submit("insert", "EXTRA")).task;
  await ledger.designate(extra.taskId, "run1", ledger.snapshot().revision);
  await ledger.claimSupplement("run1");
  await intent("run1:in:2", "EXTRA");
  if (twoInserts) {
    const second = (await ledger.submit("second", "MORE")).task;
    await ledger.designate(second.taskId, "run1", ledger.snapshot().revision);
    await ledger.claimSupplement("run1");
    await intent("run1:in:3", "MORE");
  }
  await ledger.stop(first.taskId, "run1");
  await session.append(coreEvent("turn/end", { turnId, reason: "interrupted" }));
  await ledger.finish("run1", "interrupted");
  return session.journal.events;
}

function server(accepted: string[] = [], running = false) {
  const calls: Array<{ method: string; params: Readonly<Record<string, unknown>> }> = [];
  const tasks: TaskRecord[] = [];
  function receive(submissionId: string) {
    const task: TaskRecord = { taskId: submissionId, submissionId, runId: running ? "target" : null,
      acceptedSeq: 0, content: "", continuationOf: null, state: running ? "claimed" : "completed", targetRunId: null };
    tasks.push(task);
    return task;
  }
  accepted.forEach(receive);
  const snapshot = () => ({ revision: 0, tasks: structuredClone(tasks), runs: [
    { runId: "unrelated", taskId: "another-task", state: "running" },
    ...(running ? [{ runId: "target", taskId: "run1", state: "running" }] : []),
  ] });
  let lost = false;
  const port: RemoteServerPort = {
    status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {},
    async call(_, method, params) {
      calls.push({ method, params });
      if (method === "host.describe") return { workspaces: [{ id: "ws" }] };
      if (method === "sessions.page") return { window: { events: [], beforeSeq: null, throughJournalSeq: 0 } };
      if (method === "sessions.observe") return { subscriptionId: "sub", snapshot: { tasks: snapshot(), observation: { snapshot: { throughJournalSeq: 0 } } } };
      if (method === "tasks.submit") {
        receive(String(params.submissionId));
        throw new Error("lost receipt after acceptance");
      }
      if (params.op === "stop") {
        if (!lost) { lost = true; throw new Error("lost stop"); }
        running = false;
        for (const [index, task] of tasks.entries()) tasks[index] = { ...task, state: "cancelled" };
      }
      return { snapshot: snapshot() };
    },
  };
  return { calls, port };
}

async function reopen(events: Awaited<ReturnType<typeof sequence>>) {
  const session = fresh();
  await session.appendMany(events);
  await applySessionRecovery(session);
  const ledger = await TaskLedger.open(session);
  await ledger.restart(!!interruptedRemoteTurnOf(session, true));
  return ledger;
}
async function wake(ledger: TaskLedger, port: RemoteServerPort) {
  const next = ledger.snapshot().queue[0];
  if (next) await ledger.start(next, "run2", harness, {});
  return runRemoteTurn({ session: ledger.session, port, hostId: "server", agentRunId: "run2", messageId: "msg", content: "",
    wake: true, signal: new AbortController().signal, cwd: "/unused", permissionMode: () => "default",
    space: { spaceId: "space", spaceName: "Team" }, pollMs: 1 });
}

it("observes every claimed prefix before/after turn, primary and insert intents, preserving IDs and input", async () => {
  const source = await sequence(true);
  const stopAt = source.findIndex(e => Reflect.get(Object(e.data), "op") === "stop");
  for (let n = 3; n <= stopAt; n++) {
    const events = source.slice(0, n);
    const claims = events.filter(e => Reflect.get(Object(e.data), "op") === "claim").length;
    const intents = events.filter(e => e.type === remoteSubmissionCodec.type).length;
    for (let received = 0; received <= intents; received++) {
      const ledger = await reopen(events);
      expect(ledger.session.journal.events.some(e => e.type === "agent/inbox/spliced")).toBe(false);
      const mock = server(["run1", "run1:in:2", "run1:in:3"].slice(0, received));
      const run = wake(ledger, mock.port);
      // A completed submission is observed via a snapshot. No event stream is needed.
      expect((await run).reason, "prefix " + n).toBe("completed");
      const submissions = mock.calls.filter(c => c.method === "tasks.submit").map(c => [c.params.submissionId, c.params.content]);
      // A claimed insert with no intent has never been sent. Its first sender is run2.
      const expected = [["run1", "ORIGINAL"], [intents >= 2 ? "run1:in:2" : "run2:in:2", "EXTRA"],
        [intents === 3 ? "run1:in:3" : "run2:in:3", "MORE"]];
      expect(submissions, "prefix " + n + ", accepted " + received).toEqual(expected.slice(received, claims));
    }
  }
});

it("does not re-arm a cancelled pending observation after another restart", async () => {
  const ledger = await reopen((await sequence()).slice(0, 6));
  const { queue, revision } = ledger.snapshot();
  await ledger.cancel(queue[0], revision);
  const again = await reopen(ledger.session.journal.events);
  expect(again.snapshot().queue).toEqual([]);
  expect(interruptedRemoteTurnOf(again.session, true)).toBeUndefined();
  const mock = server();
  await wake(again, mock.port);
  expect(mock.calls).toEqual([]);
});

it("honors stop at reservation, start, claim and turn/start of the observation run", async () => {
  const seed = (await sequence()).slice(0, 6);
  const restart = await reopen(seed);
  const taskId = restart.snapshot().queue[0];
  const from = restart.session.journal.events.length;
  await restart.start(taskId, "run2", harness, {});
  await restart.session.append(coreEvent("turn/start", { turnId: "new-turn", agentRunId: "run2", mode: "agent", modeRevision: 0 }));
  await restart.stop(taskId, "run2");
  const events = restart.session.journal.events;
  for (let n = from; n < events.length; n++) {
    const ledger = await reopen([...events.slice(0, n), events.at(-1)!]);
    expect(ledger.snapshot()).toMatchObject({ paused: true, queue: [] });
    expect(interruptedRemoteTurnOf(ledger.session, true)).toBeUndefined();
    const mock = server(["run1"], true);
    await reconcileRemoteStops(ledger.session, mock.port, 100, 1);
    expect(mock.calls.filter(c => c.params.op === "stop").map(c => c.params.runId)).toEqual(["target", "target"]);
    expect(mock.calls.some(c => c.method === "tasks.submit")).toBe(false);
  }
});

it("never resubmits after durable stop at any cut, and retries cancellation only for the target", async () => {
  const source = await sequence();
  const stopAt = source.findIndex(e => Reflect.get(Object(e.data), "op") === "stop");
  for (let n = stopAt + 1; n <= source.length; n++) {
    const ledger = await reopen(source.slice(0, n));
    expect(ledger.snapshot()).toMatchObject({ paused: true, queue: [] });
    expect(interruptedRemoteTurnOf(ledger.session, true)).toBeUndefined();
    const empty = server();
    await reconcileRemoteStops(ledger.session, empty.port, 2, 1);
    await wake(ledger, empty.port);
    expect(empty.calls.every(c => c.params.op === "snapshot")).toBe(true);
    const live = server(["run1", "run1:in:2"], true);
    await reconcileRemoteStops(ledger.session, live.port, 100, 1);
    expect(live.calls.filter(c => c.params.op === "stop").map(c => c.params.runId)).toEqual(["target", "target"]);
    expect(live.calls.some(c => c.method === "tasks.submit")).toBe(false);
  }
});

function gatedService(session: SessionHandle, port?: RemoteServerPort, override?: RunFactory) {
  let release!: () => void, entered!: () => void;
  const acquiring = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const inbox = new MainAgentInbox(session);
  const received: string[][] = [];
  const factory: RunFactory = { create: async () => ({
    execute: async () => {
      received.push((await inbox.claim()).map(item => item.messageId));
      return { outcome: "completed", value: null };
    }, dispose: async () => {},
  }) };
  const service = new AgentService({
    openSession: async () => session, harnessId: () => "main", readConfiguration: () => ({ mode: "agent" }),
    hasPendingNotifications: () => inbox.hasPendingNotifications(),
    reconcileStops: port ? (s, taskId) => reconcileRemoteStops(s, port, 80, 1, taskId) : undefined,
    acquire: async () => {
      entered(); await gate;
      return { ...harness, scope: new AgentScope("test"), context: {}, getService: <T>() => (override ?? factory) as T, release: async () => {} };
    },
  });
  return { service, release, acquiring, inbox, received };
}

async function application(service: AgentService) {
  const root = await createCordisRoot();
  root.context.provide?.("session.runtime", {});
  root.context.provide?.("agent.runtime", { runs: { service } });
  return { root, app: new AgentApplication(root.context) };
}

it.each(["stop", "cancel", "offline", "offline-command"] as const)("checks the remote before returning from a reserved observation %s", async op => {
  const ledger = await reopen((await sequence()).slice(0, 6));
  const mock = server(["run1"], true);
  const f = gatedService(ledger.session, mock.port);
  try {
    await f.service.recoverSession(sessionId, () => true);
    await f.acquiring;
    const { queue, revision } = await f.service.snapshot(sessionId);
    if (op === "offline" || op === "offline-command") {
      mock.port.status = () => "offline";
      if (op === "offline-command") {
        const { root, app } = await application(f.service);
        try {
          const result = await app.taskCommand({ op: "cancel", sessionId, taskId: queue[0], revision });
          expect(result.error).toContain("尚未确认");
          expect(result.snapshot.tasks.at(-1)?.state).toBe("cancelled");
        } finally { await root.dispose(); }
      } else await expect(f.service.stopCurrent(sessionId, queue[0])).rejects.toThrow(/尚未确认/);
      mock.port.status = () => "connected";
      await f.service.wakePendingSessions([sessionId], { resumePaused: false });
    } else if (op === "cancel") {
      await f.service.cancel(sessionId, queue[0], revision);
    } else expect(await f.service.stopCurrent(sessionId, queue[0])).toBe(true);
    expect(mock.calls.filter(c => c.params.op === "stop").map(c => c.params.runId)).toEqual(["target", "target"]);
    f.release();
    await f.service.waitForIdle(sessionId);
    expect(f.received).toEqual([]);
    expect((await f.service.snapshot(sessionId)).tasks.at(-1)?.state).toBe("cancelled");
  } finally { f.release(); await f.service.dispose(); }
});

async function execution(attempts = 0, insert = false) {
  const session = fresh();
  const ledger = await TaskLedger.open(session);
  await ledger.submit("run1", "ORIGINAL");
  for (let n = 0; n <= attempts; n++) {
    const id = `first${n}`;
    await ledger.start(ledger.snapshot().queue[0], id, harness, {});
    if (insert && n === 0) {
      const extra = (await ledger.submit("run1:in:2", "EXTRA")).task;
      await ledger.designate(extra.taskId, id, ledger.snapshot().revision);
      await ledger.claimSupplement(id);
    }
    await ledger.finish(id, "interrupted");
    await ledger.restart();
  }
  return ledger;
}

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it("keeps independent restart chains separate across a torn withdrawal and rejects steering them into another run", async () => {
  const ledger = await execution(1);
  const a = ledger.snapshot().queue[0];
  const b = (await ledger.submit("b", "B")).task.taskId;
  await ledger.move(b, a, ledger.snapshot().revision);
  await ledger.start(b, "B", harness, {});
  await ledger.finish("B", "interrupted");
  await ledger.restart();
  const second = ledger.snapshot().queue[0];
  await ledger.start(second, "B2", harness, {});
  await ledger.cancel(a, ledger.snapshot().revision);
  const events = ledger.session.journal.events;
  const cut = events.findIndex(event => Reflect.get(Object(event.data), "op") === "cancel");
  const again = fresh();
  await again.appendMany(events.slice(0, cut + 1));
  const recovered = await TaskLedger.open(again);
  expect(new MainAgentInbox(again).pending().map(item => item.messageId)).toEqual(["notice:B"]);
  await recovered.restart();
  const next = recovered.snapshot().queue[0];
  const user = (await recovered.submit("c", "C")).task.taskId;
  await recovered.move(user, next, recovered.snapshot().revision);
  await recovered.start(user, "C", harness, {});
  await expect(recovered.designate(next, "C", recovered.snapshot().revision)).rejects.toMatchObject({ code: "QUEUE_ORDER" });
});

it.each(["cancel-A", "stop-B", "claim-B", "proxy-cancel-A", "proxy-stop-B"])("keeps the right task after queue reorder: %s", async mode => {
  const remote = mode.startsWith("proxy");
  const ledger = remote ? await reopen((await sequence()).slice(0, 6)) : await execution(1);
  const a = ledger.snapshot().queue[0];
  const b = (await ledger.submit("b", "B")).task.taskId;
  await ledger.pause();
  const other = await execution();
  const ops: unknown[] = [];
  const port: RemoteServerPort = { ...server().port, async call(_, __, p) {
    ops.push(p.op);
    if (p.op === "cancel") await other.cancel(String(p.taskId), Number(p.revision));
    return { snapshot: other.snapshot() };
  } };
  const inbox = new MainAgentInbox(ledger.session);
  const received: unknown[] = [];
  const entered = barrier(), allow = barrier();
  const f = gatedService(ledger.session, port, { create: async ({ initial, signal }) => ({
    async execute() {
      if (initial.taskId === b) { entered.resolve(); await allow.promise; }
      if (signal.aborted) return { outcome: "cancelled", value: null };
      received.push([initial.taskId, (await inbox.claim()).map(item => item.messageId), interruptedRemoteTurnOf(ledger.session)?.agentRunId]);
      return { outcome: "completed", value: null };
    }, dispose: async () => {},
  }) });
  const { app, root } = await application(f.service);
  try {
    f.release();
    await f.service.recoverSession(sessionId, () => remote);
    const revision = async () => (await f.service.snapshot(sessionId)).revision;
    expect((await app.taskCommand({ op: "move", sessionId, taskId: b, beforeTaskId: a, revision: await revision() })).snapshot.queue).toEqual([b, a]);
    await app.taskCommand({ op: "resume", sessionId, revision: await revision() });
    await entered.promise;
    const notices = ["notice:first0", "notice:first1"];
    if (mode.endsWith("cancel-A")) {
      const result = await app.taskCommand({ op: "cancel", sessionId, taskId: a, revision: await revision() });
      expect(result.error).toBeUndefined();
      expect(inbox.pending()).toEqual([]);
      expect(ops).toEqual(remote ? ["snapshot", "cancel", "snapshot"] : []);
      if (remote) expect(other.snapshot().tasks.at(-1)?.state).toBe("cancelled");
      allow.resolve();
      await f.service.waitForIdle(sessionId);
      expect(received).toEqual([[b, [], undefined]]);
    } else {
      if (mode.endsWith("stop-B")) {
        const runId = (await f.service.snapshot(sessionId)).runs.at(-1)!.runId;
        expect((await app.taskCommand({ op: "stop", sessionId, runId })).error).toBeUndefined();
        expect(inbox.pending().map(item => item.messageId)).toEqual(remote ? [] : notices);
        expect(ops).toEqual([]);
        allow.resolve();
        await f.service.waitForIdle(sessionId);
        await app.taskCommand({ op: "resume", sessionId, revision: await revision() });
      } else allow.resolve();
      await f.service.waitForIdle(sessionId);
      expect(received).toEqual([...(mode === "claim-B" ? [[b, [], undefined]] : []), [a, remote ? [] : notices, remote ? "run1" : undefined]]);
    }
  } finally { allow.resolve(); await f.service.dispose(); await root.dispose(); }
});

it("retries the stopped run after local failure without waiting for a reconnect scan", async () => {
  const ledger = await reopen((await sequence()).slice(0, 6));
  const mock = server(["run1"], true);
  const observed = barrier();
  const port: RemoteServerPort = { ...mock.port, async call(host, method, params) {
    const response = await mock.port.call(host, method, params);
    if (method === "sessions.observe") observed.resolve();
    return response;
  } };
  const f = gatedService(ledger.session, port, { create: async ({ runId, session, signal }) => ({
    async execute() {
      const result = await runRemoteTurn({ session, port, hostId: "server", agentRunId: runId, messageId: "msg", content: "",
        wake: true, signal, cwd: "/unused", permissionMode: () => "default", pollMs: 1, cancelWaitMs: 30 });
      return { outcome: result.reason === "failed" ? "failed" : "cancelled", value: null };
    }, dispose: async () => {},
  }) });
  const { root, app } = await application(f.service);
  try {
    f.release();
    await f.service.recoverSession(sessionId, () => true);
    await observed.promise;
    const { runId, taskId } = (await f.service.snapshot(sessionId)).runs.at(-1)!;
    const retry = () => app.taskCommand({ op: "stop", runId, sessionId });
    port.status = () => "offline";
    expect((await retry()).error).toContain("尚未确认");
    await f.service.waitForIdle(sessionId);
    expect((await f.service.snapshot(sessionId)).runs.at(-1)?.state).toBe("failed");
    expect((await retry()).error).toContain("尚未确认");
    await expect(f.service.stopCurrent(sessionId, taskId)).rejects.toThrow("尚未确认");
    port.status = () => "connected";
    expect((await app.taskCommand({ op: "stop", sessionId, runId: "unknown" })).error).toContain("RUN_NOT_ACTIVE");
    expect(mock.calls.filter(c => c.params.op === "stop")).toEqual([]);
    expect((await retry()).error).toBeUndefined();
    expect(mock.calls.filter(c => c.params.op === "stop").map(c => c.params.runId)).toEqual(["target", "target"]);
    const count = mock.calls.length;
    await f.service.wakePendingSessions([sessionId], { resumePaused: false });
    expect(mock.calls).toHaveLength(count);
  } finally { await f.service.dispose(); await root.dispose(); }
});

it.each(["finish", "operation-finish"] as const)("withdraws unclaimed restart mail when %s records cancellation", async op => {
  const ledger = await execution();
  const taskId = ledger.snapshot().queue[0];
  const inbox = new MainAgentInbox(ledger.session);
  expect(inbox.pending().map(item => item.messageId)).toEqual(["notice:first0"]);
  if (op === "finish") {
    await ledger.start(taskId, "cancelled-before-claim", harness, {});
    await ledger.finish("cancelled-before-claim", "cancelled");
  } else {
    await ledger.startOperation(taskId);
    await ledger.finishOperation(taskId, "cancelled");
  }
  expect(inbox.pending()).toEqual([]);
  const events = ledger.session.journal.events;
  const cut = events.findIndex(event => Reflect.get(Object(event.data), "op") === op && Reflect.get(Object(event.data), "outcome") === "cancelled");
  expect(cut).toBeGreaterThan(0);
  const reopened = await reopen(events.slice(0, cut + 1));
  expect(new MainAgentInbox(reopened.session).pending()).toEqual([]);
  expect(reopened.snapshot().queue).toEqual([]);
});

it.each(["stop", "cancel"] as const)("withdraws only restart mail after %s including a torn discard", async op => {
  const ledger = await execution();
  const f = gatedService(ledger.session);
  try {
    await f.service.recoverSession(sessionId);
    await f.acquiring;
    const { queue, revision } = await f.service.snapshot(sessionId);
    const letter = await f.inbox.enqueue("unrelated");
    if (op === "stop") await f.service.stopCurrent(sessionId, queue[0]);
    else await f.service.cancel(sessionId, queue[0], revision);
    expect(f.inbox.pending().map(item => item.messageId)).toEqual([letter.messageId]);
    const events = ledger.session.journal.events;
    const cut = events.findIndex(event => Reflect.get(Object(event.data), "op") === op);
    const again = await reopen(events.slice(0, cut + 1));
    expect(new MainAgentInbox(again.session).pending().map(item => item.messageId)).toEqual([letter.messageId]);
    await f.inbox.discard(letter.messageId);
    f.release();
    await f.service.waitForIdle(sessionId);
    expect((await f.service.snapshot(sessionId)).tasks).toHaveLength(2);
    await f.service.submit(sessionId, "new", "NEW");
    await f.service.waitForIdle(sessionId);
    expect(f.received).toEqual([[]]);
  } finally { f.release(); await f.service.dispose(); }
});

it("confirms cancellation against a live execution queue without waking from the cancelled notice", async () => {
  const ledger = await execution();
  const f = gatedService(ledger.session);
  const proxy = await reopen((await sequence()).slice(0, 6));
  await proxy.cancel(proxy.snapshot().queue[0], proxy.snapshot().revision);
  const { root, app } = await application(f.service);
  try {
    await f.service.recoverSession(sessionId);
    await f.acquiring;
    const mock = server();
    mock.port.call = async (_, method, params) => {
      expect(method).toBe("tasks.command");
      if (params.op === "cancel") return app.taskCommand({ sessionId, op: "cancel", taskId: String(params.taskId), revision: Number(params.revision) });
      return app.taskCommand({ sessionId, op: "snapshot" });
    };
    expect(await reconcileRemoteStops(proxy.session, mock.port, 100, 1)).toBe(true);
    expect((await f.service.snapshot(sessionId)).tasks.at(-1)?.state).toBe("cancelled");
    f.release();
    await f.service.waitForIdle(sessionId);
    expect(f.received).toEqual([]);
    expect(f.inbox.pending()).toEqual([]);
    expect((await f.service.snapshot(sessionId)).tasks).toHaveLength(2);
  } finally { f.release(); await f.service.dispose(); await root.dispose(); }
});

it.each(["offline", "host.describe", "sessions.create", "sessions.update", "sessions.observe"])("resumes the original pre-intent input after %s disconnect", async stage => {
  const source = await sequence();
  const ledger = await reopen(source.slice(0, source.findIndex(e => e.type === remoteSubmissionCodec.type)));
  const mock = server();
  let online = stage !== "offline", dropped = false, subscribed = false;
  const port: RemoteServerPort = { ...mock.port, status: () => online ? "connected" : "offline",
    subscribe: listener => { subscribed = online; return mock.port.subscribe(listener); },
    call: async (id, method, params) => {
      if (!online || (!dropped && method === stage)) { dropped = true; throw new Error("disconnected"); }
      return mock.port.call(id, method, params);
    } };
  const result = wake(ledger, port);
  await new Promise(resolve => setTimeout(resolve, 10));
  online = true;
  expect((await result).reason).toBe("completed");
  expect(subscribed).toBe(true);
  expect(mock.calls.filter(c => c.method === "tasks.submit").map(c => [c.params.submissionId, c.params.content])).toEqual([["run1", "ORIGINAL"]]);
});

it.each([false, true])("settles observation and stop after three restarts (claimed insert %s)", async insert => {
  const snapshot = (await execution(3, insert)).snapshot();
  expect(snapshot).toMatchObject({ paused: true, queue: [] });
  const mock = server();
  const port: RemoteServerPort = { ...mock.port, call: async (id, method, params) => {
    if (method === "sessions.observe") return { subscriptionId: "s", snapshot: { tasks: snapshot, observation: { snapshot: { throughJournalSeq: 0 } } } };
    if (method === "tasks.command") return { snapshot };
    return mock.port.call(id, method, params);
  } };
  const source = await sequence();
  const prefix = source.slice(0, insert ? source.findIndex(e => Reflect.get(Object(e.data), "op") === "stop") : 6);
  const ledger = await reopen(prefix);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("host-shutdown"), 200);
  try {
    const result = await runRemoteTurn({ session: ledger.session, port, hostId: "server", agentRunId: "run2", messageId: "msg",
      content: "", wake: true, signal: controller.signal, cwd: "/unused", permissionMode: () => "default", pollMs: 1 });
    expect(result).toMatchObject({ reason: "failed", error: expect.stringContaining("暂停") });
    expect(mock.calls.some(c => c.method === "tasks.submit")).toBe(false);
    const stopped = await reopen(prefix);
    await stopped.cancel(stopped.snapshot().queue[0], stopped.snapshot().revision);
    const incomplete = { ...snapshot, tasks: snapshot.tasks.slice(0, -1) };
    expect(await reconcileRemoteStops(stopped.session, { ...port, call: async () => ({ snapshot: incomplete }) }, 5, 1)).toBe(false);
    expect(await reconcileRemoteStops(stopped.session, port, 50, 1)).toBe(true);
  } finally { clearTimeout(timer); }
});
