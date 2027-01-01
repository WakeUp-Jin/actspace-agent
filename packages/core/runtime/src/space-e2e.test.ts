import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { getService, inspectCordisAdmission, serviceKey } from "@actspace/cordis-adapter";
import { readApprovedState } from "@actspace/boot";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { APPLICATION_AGENT_RUNTIME_VIEW, AgentApplication } from "@actspace/agent-service";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { SPACE_SERVICE } from "@actspace/space";
import { SPACE_BOARD_SERVICE } from "@actspace/space-board";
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

const text = (value: string) => ({ type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: value }] });
const call = (name: string, args: unknown, id: string) => ({ type: "done" as const, stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call" as const, callId: id, name, arguments: JSON.stringify(args) }] });

function scriptedAdapter(workerAgentName: string, seen: Seen[]) {
  return {
    adapterVersion: "space-e2e",
    dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      const { request } = input;
      const names = request.tools.map(tool => tool.name);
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
  await view.runs.configure(coordinatorSession, { ...view.runs.configuration(coordinatorSession), model: COORDINATOR_MODEL });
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


const BOARD_WORKER_NOTE = "三条要点已写好";
const BOARD_NOTICE_TEXT = "README 要点整理完毕，可以查收";
const PLAIN_MODEL = "test:plain-model";
const SPACE_TOOL_NAMES_ALL = ["message_agents", "add_member", "update_member", "report_to_user", "suggest_keep", "board_read", "board_update", "board_plan", "assign_task", "reply_external", "propose_subscription", "session_history"];

type BoardSeen = { sessionId: string | undefined; model: string; tools: string[]; text: string; toolText: string };

/**
 * Scripted model for the board flow. The coordinator's first turn calls assign_task, reply_external, propose_subscription
 * (one per request), then answers. The Worker's first request waits on `gate` so the test can look at the board and the
 * mailbox while it is woken but has not run yet; its turn then calls board_update twice (task done, then a notice).
 */
function boardAdapter(workerAgentName: string, seen: BoardSeen[], gate: Promise<void>) {
  return {
    adapterVersion: "space-e2e-board",
    dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      const { request } = input;
      const toolResults = request.messages.filter(message => message.role === "tool").length;
      seen.push({ sessionId: request.sessionId, model: request.model, tools: request.tools.map(tool => tool.name), text: JSON.stringify(request.messages), toolText: JSON.stringify(request.messages.filter(message => message.role === "tool")) });
      if (request.model === WORKER_MODEL) {
        await gate;
        if (toolResults === 0) { yield call("board_update", { op: "update_task", taskId: "T1", status: "done", note: BOARD_WORKER_NOTE }, "worker-done"); return; }
        if (toolResults === 1) { yield call("board_update", { op: "post_notice", text: BOARD_NOTICE_TEXT }, "worker-notice"); return; }
        yield text(WORKER_REPLY); return;
      }
      if (request.model === COORDINATOR_MODEL) {
        if (toolResults === 0) { yield call("assign_task", { to: workerAgentName, title: "整理 README", detail: TASK_TEXT }, "assign"); return; }
        if (toolResults === 1) { yield call("reply_external", { eventId: "evt-1", text: "好的" }, "reply"); return; }
        if (toolResults === 2) { yield call("propose_subscription", { source: "github", reason: "想跟进仓库事件" }, "propose"); return; }
        yield text("收到。"); return;
      }
      yield text("ok");
    })(),
  };
}

it("assign_task and the board: board entry, woken Worker, board_update, notice supplement without repeats, history tool by owner, no Space tools for plain sessions", async () => {
  await booted?.shutdown();
  booted = undefined;
  resetRuntimeProcessGuardForTest();
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-space-e2e-board-"));
  cleanup.push(dataRoot);
  const workspace = join(dataRoot, "workspace");
  await mkdir(workspace, { recursive: true });
  const seen: BoardSeen[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  booted = await boot(dataRoot, workspace, boardAdapter("整理员", seen, gate) as ReturnType<typeof scriptedAdapter>);
  const context = booted.context;
  const sessions = getService(context, SESSION_RUNTIME_SERVICE)!;
  const roster = getService(context, serviceKey<RosterService>(ROSTER_SERVICE_ID))!;
  const spaces = getService(context, SPACE_SERVICE)!;
  const view = getService(context, APPLICATION_AGENT_RUNTIME_VIEW)!;

  const worker = await roster.create({ name: "整理员", description: "整理文字", model: { model: WORKER_MODEL, thinking: null } });
  const detail = await spaces.create({ name: "看板端到端", memberAgentIds: [worker.id], coordinatorModel: { model: COORDINATOR_MODEL, thinking: null } });
  const spaceId = detail.space.id;
  const coordinatorSession = detail.space.coordinator.sessionId;
  const workerSession = detail.space.members[0]!.sessionId;
  await view.runs.service.waitForIdle(workerSession);
  expect(await sessions.release(workerSession)).toBe(true); // cold Worker

  const messagesFile = homePath(dataRoot, "spaces", spaceId, "messages.jsonl");
  const readMessages = async () => (await readFile(messagesFile, "utf8").catch(() => "")).split("\n").filter(line => line.trim()).map(line => (JSON.parse(line) as { record: { kind: string } }).record);
  const coordinatorRequests = () => seen.filter(item => item.sessionId === coordinatorSession);
  const workerRequests = () => seen.filter(item => item.sessionId === workerSession);
  const noticeCount = (item: BoardSeen) => item.text.split(BOARD_NOTICE_TEXT).length - 1;

  // --- Turn 1: the coordinator assigns the task (the Worker is woken but held at its first model call).
  await view.runs.configure(coordinatorSession, { ...view.runs.configuration(coordinatorSession), model: COORDINATOR_MODEL });
  await new AgentApplication(context, "space-e2e").submitTask(coordinatorSession, "board-1", "把 README 第一段整理一下，交给整理员");
  await view.runs.service.waitForIdle(coordinatorSession);

  // The board has the task, status assigned, assignee the Worker.
  const afterAssign = await getService(context, SPACE_BOARD_SERVICE)?.read(spaceId);
  expect(afterAssign).toBeDefined();
  expect(afterAssign!.tasks).toHaveLength(1);
  expect(afterAssign!.tasks[0]).toMatchObject({ id: "T1", status: "assigned", assignee: worker.id, title: "整理 README" });
  // The Worker's mailbox has the message with the task id, and the wake started its own turn (blocked at the model call).
  await until(() => workerRequests().length > 0, "the Worker's woken first request");
  expect(workerRequests()[0]!.model).toBe(WORKER_MODEL);
  expect(workerRequests()[0]!.text).toContain("T1");
  expect(workerRequests()[0]!.text).toContain(TASK_TEXT);
  expect((await readMessages()).filter(entry => entry.kind === "agent")).toHaveLength(1);
  // The board has no notice yet, so the coordinator's first-turn requests carry none.
  expect(coordinatorRequests().every(item => noticeCount(item) === 0)).toBe(true);
  // Headless Host: no subscription module, so reply_external / propose_subscription fail with a stated reason.
  const turn1Last = coordinatorRequests()[coordinatorRequests().length - 1]!;
  expect(turn1Last.toolText).toContain("这个应用里没有订阅模块");
  expect(turn1Last.toolText.split("这个应用里没有订阅模块").length - 1).toBe(2);

  // --- The Worker runs: board_update (done), board_update (notice), reply; the result notice wakes the coordinator.
  release();
  await until(async () => (await readMessages()).some(entry => entry.kind === "result"), "the result entry");
  await view.runs.service.waitForIdle(workerSession);
  await view.runs.service.waitForIdle(coordinatorSession);
  await until(() => coordinatorRequests().some(item => item.text.includes(WORKER_REPLY)), "the coordinator's request after the result notice");
  await view.runs.service.waitForIdle(coordinatorSession);
  const board = getService(context, SPACE_BOARD_SERVICE)!;
  const after = await board.read(spaceId);
  expect(after.tasks[0]).toMatchObject({ id: "T1", status: "done", note: BOARD_WORKER_NOTE });
  expect(after.notices.filter(notice => notice.text === BOARD_NOTICE_TEXT)).toHaveLength(1);
  expect(workerRequests().every(item => item.model === WORKER_MODEL)).toBe(true);

  // The coordinator's next request carries the notice exactly once.
  const wakeRequest = coordinatorRequests().find(item => item.text.includes(WORKER_REPLY))!;
  expect(noticeCount(wakeRequest)).toBe(1);

  // --- Turn 2: nothing changed on the board, so the notice is not appended again.
  const before = coordinatorRequests().length;
  await new AgentApplication(context, "space-e2e").submitTask(coordinatorSession, "board-2", "还有别的要补充吗");
  await view.runs.service.waitForIdle(coordinatorSession);
  const next = coordinatorRequests().slice(before);
  expect(next.length).toBeGreaterThan(0);
  expect(next.every(item => noticeCount(item) === 1)).toBe(true);

  // --- Tool lists.
  // The Worker's session (it has an owner) has session_history plus the board tools, and not the coordinator-only ones.
  const workerTools = workerRequests()[0]!.tools;
  expect(workerTools).toContain("session_history");
  expect(workerTools).toEqual(expect.arrayContaining(["message_agents", "board_read", "board_update"]));
  expect(workerTools).not.toContain("assign_task");
  expect(workerTools).not.toContain("report_to_user");
  // The coordinator uses the default Agent, whose base Harness excludes session_history.
  const coordinatorTools = coordinatorRequests()[0]!.tools;
  expect(coordinatorTools).toEqual(expect.arrayContaining(["assign_task", "board_read", "board_update", "reply_external", "propose_subscription"]));
  expect(coordinatorTools).not.toContain("report_to_user");
  expect(coordinatorTools).not.toContain("session_history");

  // --- A plain session of the default Agent sees none of the Space tools.
  const plain = await new AgentApplication(context, "space-e2e").createMainSession(undefined, workspace);
  await view.runs.configure(plain.sessionId, { ...view.runs.configuration(plain.sessionId), model: PLAIN_MODEL });
  await new AgentApplication(context, "space-e2e").submitTask(plain.sessionId, "plain-1", "你好");
  await view.runs.service.waitForIdle(plain.sessionId);
  const plainRequests = seen.filter(item => item.sessionId === plain.sessionId);
  expect(plainRequests.length).toBeGreaterThan(0);
  for (const item of plainRequests) {
    expect(item.model).toBe(PLAIN_MODEL);
    expect(item.tools.filter(name => SPACE_TOOL_NAMES_ALL.includes(name))).toEqual([]);
  }
}, 90_000);

it("looks up facts itself, accepts blank add_member fields for both modes and assigns the work to a Space member", async () => {
  await booted?.shutdown();
  booted = undefined;
  resetRuntimeProcessGuardForTest();
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-space-members-"));
  cleanup.push(dataRoot);
  const workspace = join(dataRoot, "workspace");
  await mkdir(workspace, { recursive: true });
  const fact = "菜单只展示一次费用提示";
  await writeFile(join(workspace, "menu.md"), fact);
  const requests: LlmAdapterDispatchInput["request"][] = [];
  const actions = [
    call("read_file", { path: "menu.md" }, "lookup"),
    call("add_member", { agentId: "", name: "设计师", description: "交互设计", guidance: "只提交设计方案" }, "create"),
    call("add_member", { agentId: "agt_main", name: "", description: "", guidance: "" }, "invite"),
    call("assign_task", { to: "设计师", title: "设计菜单", detail: `${fact}。提交菜单草图，等审核` }, "assign"),
  ];
  booted = await boot(dataRoot, workspace, {
    adapterVersion: "space-e2e-members",
    dispatch: async ({ request }) => (async function* () {
      requests.push(request);
      // Coordinator and Worker share a model. Use their distinct tool sets to script each role.
      const names = request.tools.map(tool => tool.name);
      const results = request.messages.filter(message => message.role === "tool");
      if (names.includes("add_member")) yield actions[results.length] ?? text("收到。");
      else yield text("草图已提交。");
    })(),
  });
  const context = booted.context;
  const spaces = getService(context, SPACE_SERVICE)!;
  const view = getService(context, APPLICATION_AGENT_RUNTIME_VIEW)!;
  const model = { model: COORDINATOR_MODEL, thinking: null };
  const rule = "SPACE_RULE：交付物一律放在 out/ 目录";
  const { space } = await spaces.create({ name: "成员派单", workDir: workspace, coordinatorModel: model, instructions: rule });
  const lead = space.coordinator.sessionId;
  await new AgentApplication(context, "space-e2e").submitTask(lead, "members-1", "查菜单规范，新建设计师出草图等我审核，再拉入名册里的 ActSpace");
  await view.runs.service.waitForIdle(lead);

  const coordinator = requests.filter(request => request.sessionId === lead);
  const coordinatorTools = coordinator[0]!.tools.map(tool => tool.name);
  expect(coordinatorTools).toEqual(expect.arrayContaining(["read_file", "add_member", "assign_task"]));
  expect(coordinatorTools).not.toContain("agent");
  expect(coordinatorTools).not.toContain("agent_fork");
  expect(JSON.stringify(coordinator[1]!.messages.filter(message => message.role === "tool"))).toContain(fact);
  const system = JSON.stringify(coordinator[0]!.messages.filter(message => message.role === "system"));
  expect(system).toContain("小的查找自己做");
  expect(system).not.toContain("agent_fork");
  // The Space's AGENTS.md is a rule in the system prompt, once; the Space supplement does not repeat it.
  const count = (request: LlmAdapterDispatchInput["request"]) => JSON.stringify(request.messages).split(rule).length - 1;
  expect(await readFile(homePath(dataRoot, "spaces", space.id, "AGENTS.md"), "utf8")).toBe(rule);
  expect(system).toContain(rule);
  for (const request of coordinator) expect(count(request)).toBe(1);
  const members = (await spaces.get(space.id))!.members;
  expect(members).toHaveLength(2);
  expect(members).toContainEqual(expect.objectContaining({ agentId: "agt_main", addedBy: "coordinator", local: false }));
  const designer = members.find(member => member.name === "设计师")!;
  expect(designer).toMatchObject({ local: true, addedBy: "coordinator" });
  const board = await getService(context, SPACE_BOARD_SERVICE)!.read(space.id);
  expect(board.tasks).toMatchObject([{ title: "设计菜单", assignee: designer.agentId }]);
  await until(() => requests.some(request => request.sessionId === designer.sessionId), "the new Worker's request");
  await view.runs.service.waitForIdle(designer.sessionId);
  await until(() => requests.some(request => request.sessionId === lead && JSON.stringify(request.messages).includes("草图已提交。")), "the designer's result notice");
  await view.runs.service.waitForIdle(lead);
  const worker = requests.find(request => request.sessionId === designer.sessionId)!;
  expect(worker.model).toBe(COORDINATOR_MODEL);
  expect(JSON.stringify(worker.messages)).toContain("提交菜单草图，等审核");
  expect(JSON.stringify(worker.messages)).toContain(fact);
  expect(JSON.stringify(worker.messages)).not.toContain("别为一次查找就新建成员");
  // A member the coordinator created a moment ago follows the same instructions.
  expect(JSON.stringify(worker.messages.filter(message => message.role === "system"))).toContain(rule);
  expect(count(worker)).toBe(1);

  // An edit takes effect on the next Turn of every session, and the old text is gone from the prompt.
  const next = "SPACE_RULE：交付物改放 dist/ 目录";
  await spaces.update(space.id, { instructions: next });
  const before = requests.length;
  await new AgentApplication(context, "space-e2e").submitTask(lead, "members-2", "继续");
  await view.runs.service.waitForIdle(lead);
  const later = requests.slice(before).filter(request => request.sessionId === lead);
  expect(later.length).toBeGreaterThan(0);
  for (const request of later) {
    const prompt = JSON.stringify(request.messages.filter(message => message.role === "system"));
    expect(prompt).toContain(next);
    expect(prompt).not.toContain(rule);
  }
}, 90_000);

it("lets the coordinator keep the Space instructions with its ordinary file tools: no approval, and the next Turn follows them", async () => {
  await booted?.shutdown();
  booted = undefined;
  resetRuntimeProcessGuardForTest();
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-space-rules-"));
  cleanup.push(dataRoot);
  const workspace = join(dataRoot, "workspace");
  await mkdir(workspace, { recursive: true });
  const requests: LlmAdapterDispatchInput["request"][] = [];
  const script: ReturnType<typeof call | typeof text>[] = [];
  booted = await boot(dataRoot, workspace, {
    adapterVersion: "space-e2e-rules",
    dispatch: async ({ request }) => (async function* () {
      // Only the coordinator has add_member; anything else (a title request) gets plain text.
      if (!request.tools.some(tool => tool.name === "add_member")) { yield text("标题"); return; }
      requests.push(request);
      yield script.shift() ?? text("好的。");
    })(),
  });
  const context = booted.context;
  const spaces = getService(context, SPACE_SERVICE)!;
  const view = getService(context, APPLICATION_AGENT_RUNTIME_VIEW)!;
  const { space } = await spaces.create({ name: "指令", workDir: workspace, coordinatorModel: { model: COORDINATOR_MODEL, thinking: null } });
  // Default mode: anything outside the workspace that is not exempt would wait for the user, and nobody answers here.
  await spaces.update(space.id, { memberPermission: "default" });
  const lead = space.coordinator.sessionId;
  const file = homePath(dataRoot, "spaces", space.id, "AGENTS.md");
  const systemOf = (request: LlmAdapterDispatchInput["request"]) => JSON.stringify(request.messages.filter(message => message.role === "system"));
  const turn = async (id: string, input: string) => {
    const before = requests.length;
    await new AgentApplication(context, "space-e2e").submitTask(lead, id, input);
    await view.runs.service.waitForIdle(lead);
    return requests.slice(before);
  };
  await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

  // Turn 1: the user states a lasting rule; the coordinator creates the file.
  const first = "- 回复一律用中文\n";
  script.push(call("write_file", { path: file, content: first }, "write-rule"), text("记下了：回复一律用中文。"));
  const one = await turn("rules-1", "以后这个 Space 里回复一律用中文");
  expect(one).toHaveLength(2);
  // Its prompt says where the file is and that it keeps it; the file tools are the ordinary ones.
  expect(systemOf(one[0]!)).toContain(JSON.stringify(`由你维护：${file}`).slice(1, -1));
  expect(one[0]!.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(["read_file", "edit_file", "write_file"]));
  expect(one[0]!.tools.map(tool => tool.name).filter(name => /instruction/i.test(name))).toEqual([]);
  expect(await readFile(file, "utf8")).toBe(first);
  // The Turn ran on the prompt it started with; the file is read again when it stops, so the UI shows it.
  for (const request of one) expect(systemOf(request)).not.toContain("回复一律用中文");
  await until(() => spaces.sessionContext(lead)?.instructions === first, "the instructions written by the coordinator");

  // Turn 2 follows the new rule from its first request, and adds a second one with read_file + edit_file.
  script.push(call("read_file", { path: file }, "read-rule"), call("edit_file", { path: file, old_string: "- 回复一律用中文\n", new_string: "- 回复一律用中文\n- 改完要跑 pnpm test\n" }, "edit-rule"), text("好的。"));
  const two = await turn("rules-2", "改完代码都要跑 pnpm test，也记下来");
  expect(two).toHaveLength(3);
  for (const request of two) {
    expect(systemOf(request)).toContain("回复一律用中文");
    expect(systemOf(request)).not.toContain("改完要跑 pnpm test");
  }
  expect(JSON.stringify(two[1]!.messages.filter(message => message.role === "tool").at(-1))).toContain("回复一律用中文");
  expect(await readFile(file, "utf8")).toBe("- 回复一律用中文\n- 改完要跑 pnpm test\n");

  // Turn 3 has both, with no restart and no save from the UI.
  const three = await turn("rules-3", "继续");
  expect(three.length).toBeGreaterThan(0);
  for (const request of three) expect(systemOf(request)).toContain("改完要跑 pnpm test");
  expect((await spaces.get(space.id))!.space.instructions).toBe("- 回复一律用中文\n- 改完要跑 pnpm test\n");
  // space.json never holds the text.
  expect(JSON.parse(await readFile(homePath(dataRoot, "spaces", space.id, "space.json"), "utf8")).instructions).toBe("");
}, 90_000);
