import { MainAgentInbox } from "@actspace/agent";
import { QUEUE_EVENT, RUN_EVENT, TASK_EVENT } from "@actspace/agent-service";
import { expect, it, vi } from "vitest";
import { sessionFacts } from "../session-state.js";
import { begin, event, finish, fixture } from "./helpers.js";

async function local() {
  const { service, detail, agent, handles, running, runtime } = await fixture();
  const { id, members } = detail.space;
  const sid = members[0].sessionId;
  const session = handles.get(sid)!.session;
  const inbox = new MainAgentInbox(session);
  const send = async (request: string) => (await service.sendMember(id, agent.id, "work", request)).callId;
  const stop = (callId?: string) => service.stopMember(id, agent.id, callId);
  const run = async () => {
    running.add(sid);
    const runId = await begin(session);
    await inbox.claim({ opensTurn: true });
    return runId;
  };
  return { sid, session, runtime, send, stop, run };
}

it("stops the local Run that claimed the returned call id and never a newer Run", async () => {
  const f = await local();
  const callId = await f.send("request-stop");
  const runId = await f.run();
  expect(callId).not.toBe(runId);
  expect(await f.stop("unknown")).toEqual({ callIds: [] });
  expect(await f.stop(runId)).toEqual({ callIds: [] });
  const queued = await f.send("later");
  expect(await f.stop(queued)).toEqual({ callIds: [] });
  expect(f.runtime.stopRun).not.toHaveBeenCalled();
  expect(await f.stop(callId)).toEqual({ callIds: [callId] });
  expect(f.runtime.stopRun).toHaveBeenCalledWith(f.sid, runId);
  expect(sessionFacts(f.session).finished).toMatchObject({ id: runId, outcome: "stopped" });
  const next = await f.run();
  expect(await f.stop(callId)).toEqual({ callIds: [] });
  expect(sessionFacts(f.session).running?.id).toBe(next);
  expect(f.runtime.stopRun).toHaveBeenCalledTimes(1);
  expect(f.runtime.stop).not.toHaveBeenCalled();
  await f.stop();
  expect(f.runtime.stop).toHaveBeenCalledWith(f.sid);
});

it("returns no stopped id if the Run settles between matching and abort", async () => {
  const f = await local();
  const callId = await f.send("raced");
  const runId = await f.run();
  vi.mocked(f.runtime.stopRun).mockImplementationOnce(async () => {
    await finish(f.session, runId, "completed");
    await begin(f.session, false);
    return false;
  });
  expect(await f.stop(callId)).toEqual({ callIds: [] });
  expect(f.runtime.stopRun).toHaveBeenCalledWith(f.sid, runId);
  expect(f.runtime.stop).not.toHaveBeenCalled();
});

it("keeps the claimed id on its own interrupted continuation", async () => {
  const f = await local();
  const callId = await f.send("resume");
  const runId = await f.run();
  const sessionId = f.sid;
  await event(f.session, QUEUE_EVENT, { sessionId, op: "recover" });
  await event(f.session, TASK_EVENT, { sessionId, op: "restart", runId, taskId: "next", attempt: 1 });
  await event(f.session, RUN_EVENT, { sessionId, op: "start", runId: "continued", taskId: "next" });
  expect(await f.stop(callId)).toEqual({ callIds: [callId] });
  expect(f.runtime.stopRun).toHaveBeenCalledWith(sessionId, "continued");
});
