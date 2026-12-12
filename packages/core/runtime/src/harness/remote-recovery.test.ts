import { expect, it } from "vitest";
import { TaskLedger, taskCodecs } from "@actspace/agent-service";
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
        for (const task of tasks) task.state = "cancelled";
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
