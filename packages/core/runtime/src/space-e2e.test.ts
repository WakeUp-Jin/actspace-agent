import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { getService, inspectCordisAdmission, serviceKey } from "@actspace/cordis-adapter";
import { readApprovedState } from "@actspace/boot";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { APPLICATION_AGENT_RUNTIME_VIEW, AgentApplication } from "@actspace/agent-service";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { SPACE_SERVICE } from "@actspace/space";
import { homePath, ROSTER_SERVICE_ID, type RosterService } from "@actspace/shared";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "./profiles/composition.js";
import { runtimeCordisConfigPath } from "./config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "./service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "./startup/boot.js";
import { createRuntimeHostServices } from "./startup/host-services.js";

/**
 * Space V1 end to end (backend, batch 3): a real Host start (real Cordis, real roster, real AgentService, real Space service,
 * real tool-space), with only the model swapped for a scripted one. A Space is created; the coordinator's turn calls
 * `message_agents` to a COLD Worker (its session is not open); the Worker is woken, runs one turn on its own harness
 * (harness id = its agentId) with the model its roster record names; the coordinator's session then receives the
 * result notice, and the Space message index has a `result` entry. The base harness's selection is never touched.
 */
const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "space-e2e" };
const COORDINATOR_MODEL = "test:coordinator-model";
const WORKER_MODEL = "test:worker-model";
const TASK_TEXT = "请把 README 的第一段整理成三条要点";
const WORKER_REPLY = "整理完成：三条要点已经列在下面。";

type Seen = { sessionId: string | undefined; model: string; tools: string[]; userText: string };

function scriptedAdapter(workerAgentName: string, seen: Seen[]) {
  return {
    adapterVersion: "space-e2e",
    dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      const { request } = input;
      const names = request.tools.map(tool => tool.name);
      const text = (value: string) => ({ type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: value }] });
      const call = (name: string, args: unknown, id: string) => ({ type: "done" as const, stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call" as const, callId: id, name, arguments: JSON.stringify(args) }] });
      seen.push({ sessionId: request.sessionId, model: request.model, tools: names, userText: request.messages.filter(message => message.role === "user").map(message => JSON.stringify(message.content)).join("\n") });
      if (request.model === WORKER_MODEL && names.length > 0) { yield text(WORKER_REPLY); return; }
      if (request.model === COORDINATOR_MODEL && names.includes("message_agents")) {
        const toolResults = request.messages.filter(message => message.role === "tool").length;
        if (toolResults === 0) { yield call("message_agents", { to: [workerAgentName], text: TASK_TEXT }, "dispatch"); return; }
        yield text("已派活，等结果。"); return;
      }
      yield text("ok");
    })(),
  };
}

async function boot(dataRoot: string, workspace: string, adapter: ReturnType<typeof scriptedAdapter>): Promise<BootedRuntimeProfile> {
  const capabilitySet = { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T };
  const env = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet, createArtifact: async () => { throw new Error("No artifacts in this test."); } };
  const readArtifact = async () => { throw new Error("No artifacts in this test."); };
  return bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment: env, services: {
      ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "tmp"), model: "test", readArtifact }),
      "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter }] },
    } }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    launch: { level: "builtin", refreshed: true },
    disabledPlugins: [],
  });
}

const cleanup: string[] = [];
let booted: BootedRuntimeProfile | undefined;
afterAll(async () => {
  await booted?.shutdown();
  resetRuntimeProcessGuardForTest();
  await Promise.all(cleanup.map(path => rm(path, { recursive: true, force: true })));
});

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

it("a coordinator messages a cold Worker; the Worker runs on its own harness and model; the coordinator gets the result notice", async () => {
  resetRuntimeProcessGuardForTest();
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-space-e2e-"));
  cleanup.push(dataRoot);
  const workspace = join(dataRoot, "workspace");
  await mkdir(workspace, { recursive: true });
  const seen: Seen[] = [];
  booted = await boot(dataRoot, workspace, scriptedAdapter("整理员", seen));
  const context = booted.context;
  const runtime = getService(context, AGENT_RUNTIME_SERVICE)!;
  const sessions = getService(context, SESSION_RUNTIME_SERVICE)!;
  const roster = getService(context, serviceKey<RosterService>(ROSTER_SERVICE_ID))!;
  const spaces = getService(context, SPACE_SERVICE)!;
  const view = getService(context, APPLICATION_AGENT_RUNTIME_VIEW)!;
  expect(spaces).toBeDefined();
  expect(view).toBeDefined();

  // Record the harness each run acquires: the real HarnessControl, observed from outside.
  const acquired: string[] = [];
  const control = runtime.harnesses;
  const realAcquire = control.acquire.bind(control);
  control.acquire = (async (harnessId: string, ...rest: [AbortSignal?, string?]) => { acquired.push(harnessId); return realAcquire(harnessId, ...rest); }) as typeof control.acquire;
  const baseBefore = await readApprovedState(dataRoot);

  // A roster Agent with its own model, and a Space with it as the Worker and a different coordinator model.
  const worker = await roster.create({ name: "整理员", description: "整理文字", model: { model: WORKER_MODEL, thinking: null } });
  const detail = await spaces.create({ name: "端到端", memberAgentIds: [worker.id], coordinatorModel: { model: COORDINATOR_MODEL, thinking: null } });
  const spaceId = detail.space.id;
  const coordinatorSession = detail.space.coordinator.sessionId;
  const workerSession = detail.space.members[0]!.sessionId;
  expect(sessions.snapshot(await sessions.resume(workerSession)).ownerAgentId).toBe(worker.id);

  // Make the Worker cold: its session is not open when the message arrives.
  await view.runs.service.waitForIdle(workerSession);
  expect(await sessions.release(workerSession)).toBe(true);
  expect(sessions.getOpen(workerSession)).toBeUndefined();

  // A user turn takes the model from the composer (the Host's `sessions.create` configures it the same way); a wake takes it from the Space.
  view.runs.configure(coordinatorSession, { ...view.runs.configuration(coordinatorSession), model: COORDINATOR_MODEL });
  // The user gives the coordinator a task; its (scripted) model calls message_agents to the Worker.
  await new AgentApplication(context, "space-e2e").submitTask(coordinatorSession, "e2e-1", "把 README 第一段整理一下，交给整理员");
  const messagesFile = homePath(dataRoot, "spaces", spaceId, "messages.jsonl");
  const readMessages = async () => (await readFile(messagesFile, "utf8").catch(() => "")).split("\n").filter(line => line.trim()).map(line => (JSON.parse(line) as { record: { kind: string; outcome?: string; from?: unknown; to?: unknown } }).record);
  await until(async () => (await readMessages()).some(entry => entry.kind === "result"), "the result entry in messages.jsonl");
  await view.runs.service.waitForIdle(workerSession);
  await view.runs.service.waitForIdle(coordinatorSession);
  // The result wakes the coordinator again (its third request: start, after the tool result, after the notice); wait for that turn to settle too.
  await until(() => seen.some(item => item.sessionId === coordinatorSession && item.userText.includes(WORKER_REPLY)), "the coordinator's request that carries the result notice");
  await view.runs.service.waitForIdle(coordinatorSession);

  // 1. The Worker's turn ran on its own harness, not the base one.
  expect(acquired).toContain(worker.id);
  const workerRequests = seen.filter(item => item.sessionId === workerSession);
  expect(workerRequests.length).toBeGreaterThan(0);
  // 2. With the model its roster record names (the coordinator's model is a different one).
  expect(new Set(workerRequests.map(item => item.model))).toEqual(new Set([WORKER_MODEL]));
  expect(workerRequests[0]!.userText).toContain(TASK_TEXT);
  // The Worker's session was opened by the wake (it was cold), and still belongs to the Worker.
  expect(sessions.getOpen(workerSession)).toBeDefined();
  expect(sessions.snapshot(sessions.getOpen(workerSession)!).ownerAgentId).toBe(worker.id);
  // The coordinator ran on the base harness with its own model.
  const coordinatorRequests = seen.filter(item => item.sessionId === coordinatorSession);
  expect(new Set(coordinatorRequests.map(item => item.model))).toEqual(new Set([COORDINATOR_MODEL]));
  expect(acquired.filter(id => id !== worker.id && id !== "main")).toEqual([]);

  // 3. The coordinator's session received the result notice: it is in the second request, and in the session's inbox events.
  expect(coordinatorRequests[coordinatorRequests.length - 1]!.userText).toContain(WORKER_REPLY);
  const inboxEvents = (await sessions.inspectEvents(coordinatorSession)).filter(event => event.type.startsWith("agent/inbox"));
  expect(JSON.stringify(inboxEvents)).toContain(WORKER_REPLY);
  const entries = await readMessages();
  expect(entries.filter(entry => entry.kind === "result")).toHaveLength(1);
  expect(entries.filter(entry => entry.kind === "agent")).toHaveLength(1);
  expect(await spaces.messages(spaceId)).toMatchObject({ entries: expect.arrayContaining([expect.objectContaining({ kind: "result" })]) });

  // 4. The base's selection was not changed by any of this.
  expect(await readApprovedState(dataRoot)).toEqual(baseBefore);
}, 90_000);
