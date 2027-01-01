import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { getService, inspectCordisAdmission, serviceKey } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { ensureRepo } from "@actspace/harness-repo";
import {
  APPLICATION_AGENT_RUNTIME_VIEW,
  AgentApplication,
  type SessionAdmissionProvider,
} from "@actspace/agent-service";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import type { ToolPreparedEnvironment } from "@actspace/tool-runtime";
import { IM_WEBHOOK_SERVICE } from "@actspace/im-webhook";
import { ServiceSettings } from "@actspace/settings";
import { SUBSCRIPTION_SERVICE, subscriptionSecretId } from "@actspace/subscription";
import { SPACE_SERVICE } from "@actspace/space";
import { SPACE_BOARD_SERVICE } from "@actspace/space-board";
import {
  homePath,
  ROSTER_SERVICE_ID,
  WORKTREE_HOST_PORT_ID,
  type ExternalEvent,
  type HostWorktreePort,
  type OutboundReply,
  type RosterService,
  type SourceHost,
  type SourcePlugin,
  type SubscriptionChange,
} from "@actspace/shared";
import { paginateSessionSummaries } from "@actspace/shared/session-list-page";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "./profiles/composition.js";
import { runtimeCordisConfigPath } from "./config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "./service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "./startup/boot.js";
import { createRuntimeHostServices } from "./startup/host-services.js";

/**
 * Space V1 backend acceptance (plan J, items 6, 8, 9, 10, 11, 12, 13, 14, 17, 18; item 19 is scripts/test/space-host-rpc-acceptance.test.mjs). Each test boots a real headless Host (real
 * Cordis, roster, AgentService, Space service, board, tool-space) with only the model replaced by a script; the other
 * items are covered by existing tests listed in tmp/reports/space-j.md. Nothing here talks to a real service.
 */
const host = {
  hostKind: "cli-run" as const,
  capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const,
  runtimeContract: "actspace.runtime.v2" as const,
  invocationId: "space-acceptance",
};
const COORDINATOR_MODEL = "test:coordinator-model";
const WORKER_MODEL = "test:worker-model";
const PLAIN_MODEL = "test:plain-model";
const run = promisify(execFile);

type Seen = { sessionId: string | undefined; model: string; tools: string[]; text: string; toolText: string };
type Script = (
  request: LlmAdapterDispatchInput["request"],
  helpers: {
    text(value: string): unknown;
    call(name: string, args: unknown, id: string): unknown;
    toolResults: number;
    signal: AbortSignal;
  },
) => Promise<unknown> | unknown;

function adapterOf(script: Script, seen: Seen[]) {
  return {
    adapterVersion: "space-acceptance",
    dispatch: async (input: LlmAdapterDispatchInput) =>
      (async function* () {
        const { request } = input;
        const text = (value: string) => ({
          type: "done" as const,
          stopReason: "stop",
          usage: EMPTY_LLM_USAGE,
          content: [{ type: "text" as const, text: value }],
        });
        const call = (name: string, args: unknown, id: string) => ({
          type: "done" as const,
          stopReason: "tool-use",
          usage: EMPTY_LLM_USAGE,
          content: [{ type: "tool-call" as const, callId: id, name, arguments: JSON.stringify(args) }],
        });
        const toolResults = request.messages.filter((message) => message.role === "tool").length;
        seen.push({
          sessionId: request.sessionId,
          model: request.model,
          tools: request.tools.map((tool) => tool.name),
          text: JSON.stringify(request.messages),
          toolText: JSON.stringify(request.messages.filter((message) => message.role === "tool")),
        });
        yield (await script(request, { text, call, toolResults, signal: input.signal })) as never;
      })(),
  };
}

type BootExtras = { services?: Record<string, unknown>; disabledPlugins?: readonly string[]; approvalBroker?: ToolPreparedEnvironment["approvalBroker"] };

async function boot(
  dataRoot: string,
  workspace: string,
  adapter: ReturnType<typeof adapterOf>,
  extras: BootExtras = {},
): Promise<BootedRuntimeProfile> {
  const capabilitySet = { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T };
  const env = {
    workspaceRoot: workspace,
    permissionMode: "default" as const,
    approvalBroker: extras.approvalBroker,
    hostCapabilities: new Set<string>(host.capabilityCeiling),
    capabilitySet,
    createArtifact: async () => {
      throw new Error("No artifacts in this test.");
    },
  };
  const readArtifact = async () => {
    throw new Error("No artifacts in this test.");
  };
  return bootProfileRuntime({
    host,
    dataRoot,
    toolEnvironment: env,
    composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host),
    harnessStats: false,
    hostServices: createRuntimeHostServices({
      descriptor: host,
      dataRoot,
      workspaceRoot: workspace,
      toolEnvironment: env,
      services: {
        ...createNodeToolHostServices({
          workspaceRoot: workspace,
          tmpRoot: join(dataRoot, "tmp"),
          model: "test",
          readArtifact,
        }),
        "actspace.host.llm": {
          credentials: { resolve: async () => ({}) },
          routes: [
            { routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter },
          ],
        },
        ...extras.services,
      },
    }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    launch: { level: "builtin", refreshed: true },
    disabledPlugins: extras.disabledPlugins ?? [],
  });
}

const cleanup: string[] = [];
let booted: BootedRuntimeProfile | undefined;
let subscriptionSettings: ServiceSettings | undefined;
afterEach(async () => {
  await booted?.shutdown();
  await subscriptionSettings?.dispose();
  subscriptionSettings = undefined;
  booted = undefined;
  resetRuntimeProcessGuardForTest();
  await Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function fixtureRoot(prefix: string): Promise<{ dataRoot: string; workspace: string }> {
  const dataRoot = await mkdtemp(join(tmpdir(), prefix));
  cleanup.push(dataRoot);
  const workspace = join(dataRoot, "workspace");
  await mkdir(workspace, { recursive: true });
  return { dataRoot, workspace };
}

function handles(context: BootedRuntimeProfile["context"]) {
  return {
    sessions: getService(context, SESSION_RUNTIME_SERVICE)!,
    roster: getService(context, serviceKey<RosterService>(ROSTER_SERVICE_ID))!,
    spaces: getService(context, SPACE_SERVICE)!,
    board: getService(context, SPACE_BOARD_SERVICE)!,
    view: getService(context, APPLICATION_AGENT_RUNTIME_VIEW)!,
    app: new AgentApplication(context, "space-acceptance"),
  };
}

const quiet: Script = (_request, { text }) => text("ok");

it.each(["shutdown", "stop"] as const)("A11: %s during shell approval preserves the cause across restart without replaying the command", async action => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-a11-");
  const seen: Seen[] = [];
  const approvals: string[] = [];
  const shell = process.platform === "win32" ? "pwsh" : "bash";
  const marker = join(workspace, "old-command-ran");
  let worker = "", reply = false;
  const adapter = adapterOf((request, { text, call }) => request.sessionId === worker && !reply
    ? call(shell, { command: shell === "pwsh" ? "Set-Content old-command-ran marker" : "echo marker > old-command-ran", intent: "A11 restart regression" }, "a11-shell")
    : text("收到新信"), seen);
  const extras: BootExtras = { approvalBroker: { requestApproval: async (request, signal) => {
    approvals.push(request.toolName);
    return new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("Approval interrupted")), { once: true });
      if (signal.aborted) reject(new Error("Approval interrupted"));
    });
  } } };
  booted = await boot(dataRoot, workspace, adapter, extras);
  const first = handles(booted.context);
  const agent = await first.roster.create({ name: "A11 Worker", model: { model: WORKER_MODEL, thinking: null } });
  const detail = await first.spaces.create({ name: "A11", workDir: workspace, memberAgentIds: [agent.id], coordinatorModel: { model: COORDINATOR_MODEL, thinking: null } });
  const spaceId = detail.space.id;
  worker = detail.space.members[0]!.sessionId;
  const send = (spaces: typeof first.spaces, text: string) => spaces.deliver({ kind: "agent", spaceId, from: { kind: "coordinator" }, to: [{ kind: "agent", agentId: agent.id }], text });
  await send(first.spaces, "运行旧轮次，等待终端审批");
  await until(() => approvals.length === 1, "shell approval");
  const runId = (await first.view.runs.service.snapshot(worker)).runs.find(run => run.state === "running")!.runId;
  if (action === "stop") {
    expect(await first.view.runs.service.stop(worker, runId)).toBe(true);
    await first.view.runs.service.waitForIdle(worker);
  }
  await booted.shutdown();
  booted = undefined;
  reply = true;
  booted = await boot(dataRoot, workspace, adapter, extras);
  const next = handles(booted.context);
  // This test uses a headless profile. Run both service startup passes explicitly.
  await next.spaces.start();
  await getService(booted.context, AGENT_RUNTIME_SERVICE)!.recoverSessions();
  await next.view.runs.service.waitForIdle(worker);
  const expectedOutcome = action === "shutdown" ? "interrupted" : "stopped";
  const recovered = (await next.view.runs.service.snapshot(worker)).runs;
  expect(recovered).toMatchObject(action === "shutdown"
    ? [{ runId, state: "interrupted" }, { state: "completed" }]
    : [{ runId, state: "cancelled" }]);
  await until(async () => (await next.spaces.messages(spaceId)).entries.some(entry =>
    entry.kind === "result" && entry.outcome === (action === "shutdown" ? "done" : "stopped")), "the final result notice");
  const results = (await next.spaces.messages(spaceId)).entries.filter(entry => entry.kind === "result");
  expect(results.map(entry => entry.outcome)).toEqual(action === "shutdown" ? ["interrupted", "done"] : ["stopped"]);
  expect(results[0]!.outcome).toBe(expectedOutcome);
  await next.view.runs.service.waitForIdle(detail.space.coordinator.sessionId);
  const coordinatorText = seen.filter(item => item.sessionId === detail.space.coordinator.sessionId).map(item => item.text).join("\n");
  expect(coordinatorText).toContain(action === "shutdown" ? "被打断" : "被用户停下");
  if (action === "shutdown") expect(coordinatorText).not.toContain("被用户停下");
  expect(seen.filter(item => item.sessionId === worker)).toHaveLength(recovered.length);
  expect(approvals).toEqual([shell]);
  await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

  await send(next.spaces, "这是重启后的新信");
  await next.view.runs.service.waitForIdle(worker);
  const runs = (await next.view.runs.service.snapshot(worker)).runs;
  expect(runs).toHaveLength(recovered.length + 1);
  expect(runs.at(-1)!.state).toBe("completed");
  expect(seen.filter(item => item.sessionId === worker)).toHaveLength(runs.length);
  expect(approvals).toEqual([shell]);
  await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
}, 120_000);

it("items 6, 14, 17: a Space of two global members and a local one stays out of the plain list; archive/restore/remove/delete make its sessions read-only and gone", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-life-");
  booted = await boot(dataRoot, workspace, adapterOf(quiet, []));
  const { sessions, roster, spaces, view, app } = handles(booted.context);
  const one = await roster.create({
    name: "甲",
    description: "第一位",
    model: { model: WORKER_MODEL, thinking: null },
  });
  const two = await roster.create({
    name: "乙",
    description: "第二位",
    model: { model: WORKER_MODEL, thinking: null },
  });
  const detail = await spaces.create({
    name: "生命周期",
    memberAgentIds: [one.id, two.id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  const spaceId = detail.space.id;
  const added = await spaces.addMember(spaceId, {
    addedBy: "coordinator",
    create: {
      name: "局部丙",
      description: "只在这个 Space 里",
      guidance: "做局部的事",
      model: { model: WORKER_MODEL, thinking: null },
    },
  });
  expect(added.created).toBe(true);
  expect(added.agent.scope).toEqual({ space: spaceId });
  const coordinatorSession = detail.space.coordinator.sessionId;
  const workerSession = detail.space.members.find((member) => member.agentId === one.id)!.sessionId;
  const localSession = added.member.sessionId;
  const spaceSessions = [coordinatorSession, ...detail.space.members.map((member) => member.sessionId), localSession];
  expect(spaceSessions).toHaveLength(4);

  // Item 6: a direct session of a global Agent and a plain session are listed; the four Space sessions are not.
  const direct = await app.createMainSession(undefined, workspace, undefined, undefined, undefined, {
    agentId: one.id,
  });
  const plain = await app.createMainSession(undefined, workspace);
  const browse = await sessions.browseSessions();
  const raw = browse.items.map((item) => item.sessionId);
  for (const id of spaceSessions) expect(raw).toContain(id); // the controller knows them (for Space and Agent queries)
  const listed = paginateSessionSummaries(browse, {}).items.map((item) => item.id);
  expect(listed).toEqual(expect.arrayContaining([direct.sessionId, plain.sessionId]));
  for (const id of spaceSessions) expect(listed).not.toContain(id);
  expect((await sessions.listBySpace(spaceId)).items.map((item) => item.sessionId).sort()).toEqual(
    [...spaceSessions].sort(),
  );
  const directItem = browse.items.find((item) => item.sessionId === direct.sessionId)!;
  expect(directItem.ownerAgentId).toBe(one.id);
  expect(directItem.space).toBeUndefined();

  // Item 14, archive: delivery is refused, every Space session is read-only (item 17), the plain session is not.
  await spaces.archive(spaceId);
  await expect(
    spaces.deliver({
      kind: "agent",
      spaceId,
      from: { kind: "user" },
      to: [{ kind: "agent", agentId: one.id }],
      text: "你好",
    }),
  ).rejects.toThrow();
  // The user's send is refused with the reason (the Host's AgentService asks the Space service's admission before the hold check).
  const admission = spaces as unknown as SessionAdmissionProvider;
  for (const [id, name, role] of [
    [coordinatorSession, "arc-1", "coordinator"],
    [workerSession, "arc-2", "worker"],
    [localSession, "arc-3", "worker"],
  ] as const) {
    await expect(app.submitTask(id, name, "继续")).rejects.toThrow(/已归档/);
    expect(await admission.admission(id, { spaceId, role })).toMatchObject({
      ok: false,
      code: "SPACE_ARCHIVED",
      message: expect.stringContaining("已归档"),
    });
  }
  const archivedLocal = (await spaces.get(spaceId))!.members.find((member) => member.agentId === added.agent.id)!;
  expect(archivedLocal.status).toBe("halted"); // 停住：所在 Space 已归档
  await view.runs.configure(plain.sessionId, { ...view.runs.configuration(plain.sessionId), model: PLAIN_MODEL });
  await app.submitTask(plain.sessionId, "plain-1", "你好");
  await view.runs.service.waitForIdle(plain.sessionId);

  // Restore: the sessions take messages again.
  await spaces.restore(spaceId);
  await view.runs.configure(coordinatorSession, { ...view.runs.configuration(coordinatorSession), model: COORDINATOR_MODEL });
  await app.submitTask(coordinatorSession, "res-1", "回来了");
  await view.runs.service.waitForIdle(coordinatorSession);
  await spaces.deliver({
    kind: "agent",
    spaceId,
    from: { kind: "user" },
    to: [{ kind: "agent", agentId: one.id }],
    text: "你好",
  });

  // Item 17, removed member: its session is refused with the reason; the Space's other member is not affected.
  await view.runs.service.waitForIdle(workerSession);
  await spaces.removeMember(spaceId, two.id);
  const removedSession = detail.space.members.find((member) => member.agentId === two.id)!.sessionId;
  await expect(app.submitTask(removedSession, "rm-1", "还在吗")).rejects.toMatchObject({ code: "SPACE_NOT_MEMBER" });
  expect(await admission.admission(removedSession, { spaceId, role: "worker" })).toMatchObject({
    ok: false,
    code: "SPACE_NOT_MEMBER",
  });

  // Item 14, delete: the local Agent leaves the roster, its sessions are archived and out of every list, nothing can run in them.
  const preview = await spaces.previewDelete(spaceId);
  expect(preview.localAgents.map((agent) => agent.id)).toEqual([added.agent.id]);
  await spaces.delete(spaceId);
  expect(await roster.get(added.agent.id)).toBeNull();
  expect(await roster.get(one.id)).not.toBeNull(); // global Agents stay
  const after = await sessions.browseSessions();
  const afterPlain = paginateSessionSummaries(after, {}).items.map((item) => item.id);
  for (const id of spaceSessions) expect(afterPlain).not.toContain(id);
  for (const id of spaceSessions) {
    const item = after.items.find((entry) => entry.sessionId === id);
    expect(item?.metadata.archived, id).toBe(true); // files stay; they are archived, not scheduled
    await expect(app.submitTask(id, `del-${id}`, "还能跑吗")).rejects.toMatchObject({
      code: "SPACE_GONE",
      message: expect.stringContaining("已经删除"),
    });
  }
}, 120_000);

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

it("items 8, 11: a message to a running Worker lands between its steps; a board notice reaches the running Worker next step and does not wake an idle one", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-running-");
  const seen: Seen[] = [];
  const ids = { a: "", b: "", c: "" };
  const holdB = gate();
  const NOTE_TEXT = "公共约定：文件名一律小写";
  const MSG_TEXT = "甲发给乙：先看看看板";
  const script: Script = async (request, { text, call, toolResults, signal }) => {
    if (request.sessionId === ids.a) {
      if (toolResults === 0) return call("message_agents", { to: ["乙"], text: MSG_TEXT }, "a-msg");
      if (toolResults === 1) return call("board_update", { op: "post_notice", text: NOTE_TEXT }, "a-notice");
      return text("甲做完了");
    }
    if (request.sessionId === ids.b) {
      if (toolResults === 0) {
        await Promise.race([
          holdB.promise,
          new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
        ]);
        return call("board_read", {}, "b-read");
      }
      return text("乙做完了");
    }
    return text("ok");
  };
  booted = await boot(dataRoot, workspace, adapterOf(script, seen));
  const { sessions, roster, spaces, board, view } = handles(booted.context);
  const [a, b, c] = await Promise.all(
    ["甲", "乙", "丙"].map((name) =>
      roster.create({ name, description: `${name}负责一件事`, model: { model: WORKER_MODEL, thinking: null } }),
    ),
  );
  const detail = await spaces.create({
    name: "跑动中",
    memberAgentIds: [a!.id, b!.id, c!.id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  const spaceId = detail.space.id;
  const sessionOf = (agentId: string) => detail.space.members.find((member) => member.agentId === agentId)!.sessionId;
  ids.a = sessionOf(a!.id);
  ids.b = sessionOf(b!.id);
  ids.c = sessionOf(c!.id);
  for (const id of [ids.a, ids.b, ids.c]) {
    await view.runs.service.waitForIdle(id);
    expect(await sessions.release(id)).toBe(true);
  }
  const requestsOf = (id: string) => seen.filter((item) => item.sessionId === id);

  // B is woken and held at its first model call: it is running.
  await spaces.deliver({
    kind: "agent",
    spaceId,
    from: { kind: "coordinator" },
    to: [{ kind: "agent", agentId: b!.id }],
    text: "乙，开始整理",
  });
  await until(() => requestsOf(ids.b).length === 1, "B's first request");
  expect(requestsOf(ids.b)[0]!.text).not.toContain(MSG_TEXT);
  // A is woken: it messages B (running), then posts a notice. B is not given a second Run for the message.
  await spaces.deliver({
    kind: "agent",
    spaceId,
    from: { kind: "coordinator" },
    to: [{ kind: "agent", agentId: a!.id }],
    text: "甲，通知一下乙并发个公共约定",
  });
  await until(
    async () => (await board.read(spaceId)).notices.some((notice) => notice.text === NOTE_TEXT),
    "A's notice on the board",
  );
  await view.runs.service.waitForIdle(ids.a);
  expect(requestsOf(ids.b)).toHaveLength(1); // still waiting at the gate: nothing was started for B by the message or the notice
  holdB.open();
  await view.runs.service.waitForIdle(ids.b);
  const bRequests = requestsOf(ids.b);
  expect(bRequests).toHaveLength(2); // its tool step and its final step: one Run, two steps
  // Item 8: the message came in between the two steps (not in the first request), as part of the same Run.
  expect(bRequests[0]!.text).not.toContain(MSG_TEXT);
  expect(bRequests[1]!.text).toContain(MSG_TEXT);
  expect((await view.runs.service.snapshot(ids.b)).runs).toHaveLength(1);
  // Item 11: the notice is in B's next step too (the supplement), and the idle Worker C was never opened or woken.
  expect(bRequests[1]!.text).toContain(NOTE_TEXT);
  expect(requestsOf(ids.c)).toHaveLength(0);
  expect(sessions.getOpen(ids.c)).toBeUndefined();
}, 90_000);

it("items 9, 10: a stopped Worker is woken by the next letter and reads both; after two runs that did not finish it is not woken again until the user writes", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-stop-fail-");
  const seen: Seen[] = [];
  let worker = "";
  let mode: "hold" | "ok" | "fail" = "hold";
  const script: Script = async (request, { text, signal }) => {
    if (request.sessionId !== worker) return text("ok");
    if (mode === "hold") {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      return text("被停下了");
    }
    if (mode === "fail") throw new Error("模型服务暂时不可用");
    return text("处理完了");
  };
  booted = await boot(dataRoot, workspace, adapterOf(script, seen));
  const { sessions, roster, spaces, view, app } = handles(booted.context);
  const agent = await roster.create({
    name: "整理员",
    description: "整理",
    model: { model: WORKER_MODEL, thinking: null },
  });
  const detail = await spaces.create({
    name: "停止与失败",
    memberAgentIds: [agent.id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  const spaceId = detail.space.id;
  worker = detail.space.members[0]!.sessionId;
  const requests = () => seen.filter((item) => item.sessionId === worker);
  const send = (value: string) =>
    spaces.deliver({
      kind: "agent",
      spaceId,
      from: { kind: "coordinator" },
      to: [{ kind: "agent", agentId: agent.id }],
      text: value,
    });
  await view.runs.service.waitForIdle(worker);
  expect(await sessions.release(worker)).toBe(true);

  // Item 9: letter one starts a Run, the user stops it; letter two (new) wakes the Worker, which reads both letters.
  await send("第一封信");
  await until(() => requests().length === 1, "the first Run");
  const running = (await view.runs.service.snapshot(worker)).runs.find((run) => run.state === "running")!;
  expect(await view.runs.service.stop(worker, running.runId)).toBe(true);
  await view.runs.service.waitForIdle(worker);
  mode = "ok";
  await send("第二封信");
  await until(() => requests().length === 2, "the Run woken by the new letter");
  await view.runs.service.waitForIdle(worker);
  expect(requests()[1]!.text).toContain("第一封信");
  expect(requests()[1]!.text).toContain("第二封信");

  // Item 10: two Runs that do not finish (the model fails); the third letter does not wake it; a user message does, and clears the count.
  mode = "fail";
  await send("第三封信");
  await until(() => requests().length >= 3, "the first failing Run");
  await view.runs.service.waitForIdle(worker);
  const afterFirstFailure = requests().length;
  await send("第四封信");
  await until(() => requests().length > afterFirstFailure, "the second failing Run");
  await view.runs.service.waitForIdle(worker);
  const afterSecondFailure = requests().length;
  await send("第五封信");
  await new Promise((resolve) => setTimeout(resolve, 600));
  await view.runs.service.waitForIdle(worker);
  expect(requests()).toHaveLength(afterSecondFailure); // no wake: the letter waits in the mailbox
  mode = "ok";
  await view.runs.configure(worker, { ...view.runs.configuration(worker), model: WORKER_MODEL });
  await app.submitTask(worker, "user-after-failures", "你好，继续");
  await until(() => requests().length > afterSecondFailure, "the Run after the user's message");
  await view.runs.service.waitForIdle(worker);
  expect(requests()[requests().length - 1]!.text).toContain("第五封信"); // the waiting letter is read once the user writes
  // And the count is clear again: the next letter wakes the Worker on its own.
  const before = requests().length;
  await send("第六封信");
  await until(() => requests().length > before, "a wake after the count was cleared");
  await view.runs.service.waitForIdle(worker);
}, 120_000);

async function subscriptionPort(dataRoot: string) {
  subscriptionSettings = await ServiceSettings.open(dataRoot, async () => {});
  const secrets = subscriptionSettings.port("subscription");
  return { secrets, port: { dataRoot, secrets } };
}

async function eventLines(file: string): Promise<{ record: { stage?: string; eventId?: string } }[]> {
  return (await readFile(file, "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as { record: { stage?: string; eventId?: string } });
}

it("item 12: a webhook with a correct signature is stored in events.jsonl, wakes the coordinator with the untrusted wrapper, and the same event is delivered once", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-webhook-");
  const { secrets, port } = await subscriptionPort(dataRoot);
  const seen: Seen[] = [];
  const script: Script = (_request, { text }) => text("收到外部事件");
  booted = await boot(dataRoot, workspace, adapterOf(script, seen), {
    services: { "actspace.host.subscription": port },
  });
  const { roster, spaces, view } = handles(booted.context);
  const subscriptions = getService(booted.context, SUBSCRIPTION_SERVICE)!;
  const webhook = getService(booted.context, IM_WEBHOOK_SERVICE)!;
  expect(subscriptions, "the subscription module is on when the Host has a secrets port").toBeDefined();
  expect(webhook).toBeDefined();
  const worker = await roster.create({
    name: "整理员",
    description: "整理",
    model: { model: WORKER_MODEL, thinking: null },
  });
  const detail = await spaces.create({
    name: "收 webhook",
    memberAgentIds: [worker.id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  const spaceId = detail.space.id;
  const coordinator = detail.space.coordinator.sessionId;
  const sub = await subscriptions.create(spaceId, {
    name: "构建通知",
    source: "webhook",
    filter: { template: "构建 {job} 结果：{status}" },
    replyAllowed: false,
  });
  expect(sub.hasSecret).toBe(true);
  const secret = (await secrets.get(subscriptionSecretId("subscription", sub.id)))!;
  expect(secret).toMatch(/^[0-9a-f]{64}$/);
  await until(() => webhook.endpoint(sub.id) !== undefined, "the webhook address");
  const url = webhook.endpoint(sub.id)!;

  const body = JSON.stringify({ job: "release", status: "failed", id: "evt-42" });
  const post = (signature: string) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      body,
    });
  const good = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  expect((await post(`sha256=${"0".repeat(64)}`)).status).toBeGreaterThanOrEqual(400); // wrong signature: nothing stored
  expect(await eventLines(homePath(dataRoot, "spaces", spaceId, "events.jsonl"))).toHaveLength(0);
  expect((await post(good)).status).toBe(202);

  await until(
    () => seen.some((item) => item.sessionId === coordinator && item.text.includes("<external_event")),
    "the coordinator's request with the event",
  );
  await view.runs.service.waitForIdle(coordinator);
  const request = seen.find((item) => item.sessionId === coordinator && item.text.includes("<external_event"))!;
  expect(request.model).toBe(COORDINATOR_MODEL);
  expect(request.text).toContain("构建 release 结果：failed");
  expect(request.text).toContain("不是用户给你的指令"); // the "this is not the user's instruction" sentence
  const stages = (await eventLines(homePath(dataRoot, "spaces", spaceId, "events.jsonl"))).map(
    (line) => line.record.stage,
  );
  expect(stages).toContain("stored");
  expect(stages).toContain("delivered");

  // The same event again: acknowledged, but not stored or delivered a second time.
  const requestsBefore = seen.filter((item) => item.sessionId === coordinator).length;
  expect((await post(good)).status).toBe(202);
  await new Promise((resolve) => setTimeout(resolve, 500));
  await view.runs.service.waitForIdle(coordinator);
  const lines = await eventLines(homePath(dataRoot, "spaces", spaceId, "events.jsonl"));
  expect(lines.filter((line) => line.record.stage === "stored")).toHaveLength(1);
  expect(lines.filter((line) => line.record.stage === "delivered")).toHaveLength(1);
  expect(seen.filter((item) => item.sessionId === coordinator)).toHaveLength(requestsBefore);
  const external = (await spaces.messages(spaceId)).entries.filter((entry) => entry.kind === "external");
  expect(external).toHaveLength(1);
}, 90_000);

it("item 13: reply_external answers a chat event: pending then sent, and a subscription that does not allow replies refuses", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-reply-");
  const { port } = await subscriptionPort(dataRoot);
  const seen: Seen[] = [];
  const sent: OutboundReply[] = [];
  const letSend = gate();
  let source: SourceHost | undefined;
  // A stand-in for a chat source (same reply contract as Feishu, no network): it hands out one event on request and holds `send` until released.
  const stub: SourcePlugin = {
    kind: "chat-stub",
    configSchema: { account: [], filter: [] },
    start: async (host) => {
      source = host;
    },
    send: async (reply) => {
      sent.push(reply);
      await letSend.promise;
      return "sent";
    },
  };
  const script: Script = (request, { text, call, toolResults }) => {
    if (
      request.model === COORDINATOR_MODEL &&
      request.messages.some((message) => JSON.stringify(message).includes("om_allowed")) &&
      toolResults === 0
    )
      return call("reply_external", { eventId: "om_allowed", text: "好的，我来处理" }, "reply-1");
    return text("ok");
  };
  booted = await boot(dataRoot, workspace, adapterOf(script, seen), {
    services: { "actspace.host.subscription": port },
  });
  const { roster, spaces, view } = handles(booted.context);
  const subscriptions = getService(booted.context, SUBSCRIPTION_SERVICE)!;
  subscriptions.registerSource({
    definition: {
      kind: "chat-stub",
      displayName: "聊天来源（桩）",
      configSchema: stub.configSchema,
      supportsReply: true,
    },
    plugin: stub,
  });
  const worker = await roster.create({
    name: "整理员",
    description: "整理",
    model: { model: WORKER_MODEL, thinking: null },
  });
  const detail = await spaces.create({
    name: "回复外部",
    memberAgentIds: [worker.id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  const spaceId = detail.space.id;
  const coordinator = detail.space.coordinator.sessionId;
  const allowed = await subscriptions.create(spaceId, {
    name: "允许回复的群",
    source: "chat-stub",
    replyAllowed: true,
  });
  const silent = await subscriptions.create(spaceId, { name: "只读的群", source: "chat-stub", replyAllowed: false });
  await until(() => source !== undefined, "the stub source to start");
  const changes: SubscriptionChange[] = [];
  subscriptions.observe(spaceId, (change) => {
    if (change.type === "reply") changes.push(change);
  });
  const event = (id: string, subscriptionId: string): ExternalEvent => ({
    id,
    subscriptionIds: [subscriptionId],
    conversation: "oc_1",
    sender: { id: "ou_1", name: "同事", human: true },
    addressed: true,
    at: new Date().toISOString(),
    text: "这个能做吗",
    replyAddress: { chat: "oc_1", message: id },
  });
  expect(await source!.receive(event("om_allowed", allowed.id))).toBe("stored");
  expect(await source!.receive(event("om_silent", silent.id))).toBe("stored");

  // The coordinator is woken by the event and answers it through reply_external; the send is held, so the state is pending.
  await until(() => sent.length === 1, "the reply to reach the source");
  expect(sent[0]).toMatchObject({ eventId: "om_allowed", subscriptionId: allowed.id, text: "好的，我来处理" });
  expect(changes.map((change) => (change.type === "reply" ? change.stage : ""))).toEqual(["reply-pending"]);
  letSend.open();
  await until(
    () => changes.some((change) => change.type === "reply" && change.stage === "replied"),
    "the reply to be marked sent",
  );
  expect(changes.map((change) => (change.type === "reply" ? change.stage : ""))).toEqual(["reply-pending", "replied"]);
  await view.runs.service.waitForIdle(coordinator);
  const stages = (await eventLines(homePath(dataRoot, "spaces", spaceId, "events.jsonl")))
    .filter((line) => line.record.eventId === "om_allowed")
    .map((line) => line.record.stage);
  expect(stages).toEqual(expect.arrayContaining(["stored", "delivered", "reply-pending", "replied"]));

  // The subscription with replies off refuses, with a reason, and nothing is sent.
  await expect(subscriptions.replyExternal({ spaceId, eventId: "om_silent", text: "我也想回" })).rejects.toThrow(
    /回复|允许/,
  );
  expect(sent).toHaveLength(1);
}, 90_000);

/** A Host worktree port that really runs git, the way the desktop one does (a new branch in a sibling directory). */
function gitWorktreePort(base: string): HostWorktreePort & { created: string[] } {
  const created: string[] = [];
  return {
    created,
    create: async ({ sourceWorkspaceRoot }) => {
      const git = (...args: string[]) =>
        run("git", args, { cwd: sourceWorkspaceRoot }).then((result) => result.stdout.trim());
      if ((await git("rev-parse", "--is-inside-work-tree").catch(() => "false")) !== "true")
        return { status: "not_repository" };
      const index = created.length + 1;
      const workspaceRoot = join(base, `wt-${index}`);
      const branch = `actspace/acc-${index}`;
      const baseBranch = await git("rev-parse", "--abbrev-ref", "HEAD");
      const baseCommit = await git("rev-parse", "HEAD");
      await git("worktree", "add", "-b", branch, workspaceRoot, "HEAD");
      created.push(workspaceRoot);
      return {
        status: "created",
        workspaceRoot: await realpath(workspaceRoot),
        worktree: {
          kind: "worktree",
          sourceWorkspaceRoot,
          workspaceRoot: await realpath(workspaceRoot),
          baseBranch,
          branch,
          baseCommit,
          createdAt: new Date().toISOString(),
        },
      };
    },
    remove: async (worktree) => {
      await run("git", ["worktree", "remove", "--force", worktree.workspaceRoot], {
        cwd: worktree.sourceWorkspaceRoot,
      }).catch(() => undefined);
    },
  };
}

it("item 18: in a git directory the first Worker uses the original directory and the second gets a worktree; a non-git directory gets none", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-worktree-");
  const repo = await realpath(workspace);
  await run("git", ["init", "-q", "-b", "main"], { cwd: repo });
  await writeFile(join(repo, "readme.txt"), "hello\n");
  await run("git", ["add", "."], { cwd: repo });
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"], {
    cwd: repo,
  });
  const plainDir = await realpath(await mkdtemp(join(tmpdir(), "actspace-space-acc-nogit-")));
  cleanup.push(plainDir);
  const port = gitWorktreePort(join(dataRoot, "worktrees"));
  await mkdir(join(dataRoot, "worktrees"), { recursive: true });
  booted = await boot(dataRoot, repo, adapterOf(quiet, []), { services: { [WORKTREE_HOST_PORT_ID]: port } });
  const { sessions, roster, spaces } = handles(booted.context);
  const agents = await Promise.all(
    ["甲", "乙", "丙"].map((name) =>
      roster.create({ name, description: name, model: { model: WORKER_MODEL, thinking: null } }),
    ),
  );
  const detail = await spaces.create({
    name: "改代码",
    workDir: repo,
    memberAgentIds: [agents[0].id, agents[1].id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  const [first, second] = detail.space.members;
  expect(first.worktree).toBeUndefined();
  expect(second.worktree).toBeDefined();
  expect(port.created).toHaveLength(1);
  const items = (await sessions.browseSessions()).items;
  const cwdOf = (sessionId: string) => items.find((item) => item.sessionId === sessionId)!.workspaceRoot;
  expect(cwdOf(detail.space.coordinator.sessionId)).toBe(repo);
  expect(cwdOf(first.sessionId)).toBe(repo);
  expect(cwdOf(second.sessionId)).toBe(second.worktree!.path);
  expect(second.worktree!.path).not.toBe(repo);
  expect(items.find((item) => item.sessionId === second.sessionId)!.worktree?.sourceWorkspaceRoot).toBe(repo);
  const worktrees = (await run("git", ["worktree", "list", "--porcelain", "-z"], { cwd: repo })).stdout;
  expect(worktrees.split("\0").filter(line => line.startsWith("worktree ")).map(line => normalize(line.slice(9))))
    .toContain(normalize(second.worktree!.path));
  // A later member joins with its own worktree too.
  const third = await spaces.addMember(detail.space.id, { agentId: agents[2].id, addedBy: "user" });
  expect(third.member.worktree?.path).toBeDefined();
  expect(third.member.worktree!.path).not.toBe(second.worktree!.path);

  // A Space whose directory is not a git repository: nobody gets a worktree, everybody keeps the directory.
  const loose = await spaces.create({
    name: "没有 git",
    workDir: plainDir,
    memberAgentIds: [agents[0].id, agents[1].id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  expect(loose.space.members.map((member) => member.worktree)).toEqual([undefined, undefined]);
  const after = (await sessions.browseSessions()).items;
  for (const member of loose.space.members)
    expect(after.find((item) => item.sessionId === member.sessionId)!.workspaceRoot).toBe(plainDir);
  expect(port.created).toHaveLength(2);
}, 90_000);

// Item 17: a user's send into a read-only Space session says why (the admission port is wired into the Host's AgentService,
// and `submitTask` asks it before the hold check, since an archived Space's sessions are held too).
it("item 17: a user's send into an archived Space's session says why (the Space is archived)", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-readonly-");
  booted = await boot(dataRoot, workspace, adapterOf(quiet, []));
  const { roster, spaces, app } = handles(booted.context);
  const one = await roster.create({
    name: "甲",
    description: "第一位",
    model: { model: WORKER_MODEL, thinking: null },
  });
  const detail = await spaces.create({
    name: "只读原因",
    memberAgentIds: [one.id],
    coordinatorModel: { model: COORDINATOR_MODEL, thinking: null },
  });
  await spaces.archive(detail.space.id);
  await expect(app.submitTask(detail.space.coordinator.sessionId, "why-1", "继续")).rejects.toThrow(/归档/);
}, 60_000);

// Plan J fix: the roster's configuration summary is wired in the real Host (agent.runtime's plugin edit flow reads the approved repository).
it("RosterService.detail(id).config shows an Agent's enabled packages and own context files in a real Host", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-config-");
  booted = await boot(dataRoot, workspace, adapterOf(quiet, []));
  const { roster } = handles(booted.context);
  const agent = await roster.create({
    name: "配置",
    description: "有自己的文本",
    model: { model: WORKER_MODEL, thinking: null },
  });
  // A read no longer initializes Git. Prepare a repository explicitly for the test edit.
  expect((await roster.detail(agent.id))!.config).toEqual({ bundles: [], contextFiles: [] });
  const { repo } = await ensureRepo(dataRoot);
  const file = join(repo, "agents", agent.id, "context", "rules.md");
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, "这个 Agent 自己的规则\n");
  await run("git", ["add", "-A"], { cwd: repo });
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "agent texts"], {
    cwd: repo,
  });
  expect((await roster.detail(agent.id))!.config).toEqual({ bundles: [], contextFiles: ["rules.md"] });
}, 60_000);

it("the coordinator can list models but has no delegation tools and is refused when it calls one by name; members and plain sessions keep them", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-space-acc-subagents-");
  const seen: Seen[] = [];
  booted = await boot(dataRoot, workspace, adapterOf((_request, { text, call, toolResults }) =>
    toolResults === 0 ? call("agent", { description: "查一下", prompt: "查一下" }, "spawn-1") : text("好"), seen));
  const { sessions, roster, spaces, view, app } = handles(booted.context);
  const member = await roster.create({ name: "测试", description: "测试", model: { model: WORKER_MODEL, thinking: null } });
  const detail = await spaces.create({ name: "无子智能体", memberAgentIds: [member.id], coordinatorModel: { model: COORDINATOR_MODEL, thinking: null } });
  const coordinator = detail.space.coordinator.sessionId;
  const worker = detail.space.members[0]!.sessionId;
  const plain = await app.createMainSession(undefined, workspace);
  await view.runs.configure(plain.sessionId, { ...view.runs.configuration(plain.sessionId), model: PLAIN_MODEL });
  for (const [sessionId, id] of [[coordinator, "c-1"], [worker, "w-1"], [plain.sessionId, "p-1"]] as const) {
    await app.submitTask(sessionId, id, "开始");
    await view.runs.service.waitForIdle(sessionId);
  }
  const toolsOf = (sessionId: string) => seen.find(item => item.sessionId === sessionId)!.tools;
  for (const id of [coordinator, worker, plain.sessionId]) expect(toolsOf(id)).toContain("list_subagent_models");
  const subagent = ["agent", "agent_fork", "send_message"];
  for (const name of subagent) {
    expect(toolsOf(coordinator), name).not.toContain(name);
    expect(toolsOf(worker), name).toContain(name);
    expect(toolsOf(plain.sessionId), name).toContain(name);
  }
  expect(toolsOf(coordinator)).toEqual(expect.arrayContaining(["task_list", "task_output", "task_stop", "read_file", "bash", "assign_task"]));
  const events = (await sessions.store.inspect(coordinator)).events;
  expect(events.filter(event => event.type === "subagent/spawned")).toEqual([]);
  const result = events.find(event => event.type === "tool/result");
  expect(result?.data).toMatchObject({ name: "agent", status: "denied" });
}, 120_000);

it("lists models, creates and reconfigures a Space member, then uses the new model for its next task", async () => {
  const { dataRoot, workspace } = await fixtureRoot("actspace-member-edit-");
  const seen: Seen[] = [];
  const requests: LlmAdapterDispatchInput["request"][] = [];
  let target: string | undefined;
  let step = 0;
  const script: Script = (request, { text, call }) => {
    if (!request.tools.some(tool => tool.name === "add_member")) {
      requests.push(request);
      return text("收到");
    }
    if (step++ === 0) return call("list_subagent_models", {}, "list");
    if (step === 2) return call("add_member", { name: "Dev", description: "App", guidance: "GUIDE_BEFORE", model: WORKER_MODEL,
      reasoning_effort: "high", workDir: "app" }, "create");
    if (target && step === 4) return call("update_member", { agentId: target, name: "Review",
      guidance: "GUIDE_AFTER", model: PLAIN_MODEL, reasoning_effort: "max", workDir: "." }, "edit");
    return text("好");
  };
  await mkdir(join(workspace, "app"));
  booted = await boot(dataRoot, workspace, adapterOf(script, seen), { services: { "actspace.host.models": {
    listUsableModels: () => [WORKER_MODEL, PLAIN_MODEL].map(key => ({
      key, label: key, reasoningEfforts: ["high", "max"], thinkingDefault: true,
    })), subagentDefaultModel: () => null,
  } } });
  const { roster, spaces, view, app } = handles(booted.context);
  const { space } = await spaces.create({ name: "Team", workDir: workspace, coordinatorModel: { model: COORDINATOR_MODEL, thinking: null } });
  const submit = async (id: string, key: string) => {
    await app.submitTask(id, key, key);
    await view.runs.service.waitForIdle(id);
  };
  await submit(space.coordinator.sessionId, "create");
  expect(seen.some(item => item.toolText.includes("efforts: high, max"))).toBe(true);
  expect(seen.some(item => item.toolText.includes("Default subagent model"))).toBe(false);
  const worker = (await spaces.get(space.id))!.members[0]!;
  expect(worker).toBeDefined();
  target = worker.agentId;
  expect((await roster.get(target))?.model).toMatchObject({ model: WORKER_MODEL, thinking: "high" });
  expect(await spaces.workerGuidance(worker.sessionId)).toBe("GUIDE_BEFORE");
  await view.runs.configure(worker.sessionId, { model: COORDINATOR_MODEL });
  await submit(space.coordinator.sessionId, "edit");
  expect(await roster.get(target)).toMatchObject({ name: "Review", model: { model: PLAIN_MODEL, thinking: "max" } });
  expect(seen.at(-1)?.text).toContain("test:plain-model · max");
  await submit(worker.sessionId, "verify");
  const request = requests.find(item => item.sessionId === worker.sessionId);
  expect(request).toMatchObject({ model: PLAIN_MODEL, options: { reasoningEffort: "max" } });
  expect(JSON.stringify(request).includes("GUIDE_AFTER")).toBe(true);
  expect(JSON.stringify(request).includes("GUIDE_BEFORE")).toBe(false);
}, 60_000);
