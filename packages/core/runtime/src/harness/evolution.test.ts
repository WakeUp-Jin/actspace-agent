import { harnessPaths, runGit } from "@actspace/harness-repo";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { getService, inspectCordisAdmission, serviceKey } from "@actspace/cordis-adapter";
import { readApprovedState } from "@actspace/boot";
import { ROSTER_SERVICE_ID, type RosterService } from "@actspace/shared";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { actspaceDocsRoot } from "@actspace/official-skills";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";
import { launchWithFallback, type LaunchAttempt, type LaunchResult } from "../startup/launch.js";

/**
 * The model/tool pipeline of a plugin edit, from a scripted model through the real Host: `plugin_edit_start`, write a
 * plugin bundle (the `actspace-docs` template), `plugin_edit_submit`, the user's one approval (denied once, then
 * approved), and a call of the new tool in the same turn. Then a restart: the approved bundle is loaded again.
 *
 * The edits are an Agent's own (V1-02 §5): the Session belongs to a roster Agent, so the plugin goes to that Agent's repository
 * folder and approved state, and the base Harness stays the built-in one. (A base Session's edit grows a new Agent instead: plugin-manager `agents.test.ts`.)
 */
const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "evolution" };
const TEMPLATE = join(actspaceDocsRoot, "templates", "tool-bundle");
const PURPOSE = "新增字数统计工具";

/** `enableList`: where the Agent's own list of enabled bundles lives in the worktree (`agents/<id>/harness.yml`). */
type Script = { phase: "develop" | "idle"; worktree: string; enableList: string };

/** The Agent's request carries the tools; titles and reviews have none and get a short text. */
function scriptedAdapter(script: Script, seen: string[][], worktreeOf: () => Promise<string>) {
  return {
    adapterVersion: "evolution",
    dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      const names = input.request.tools.map(tool => tool.name);
      const text = (value: string) => ({ type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: value }] });
      const call = (name: string, args: unknown, id: string) => ({ type: "done" as const, stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call" as const, callId: id, name, arguments: JSON.stringify(args) }] });
      if (!names.includes("plugin_edit_start")) { yield text("ok"); return; }
      seen.push(names);
      if (script.phase === "idle") { yield text("done"); return; }
      const done = input.request.messages.filter(message => message.role === "tool").length;
      if (done === 0 || done === 2) { yield call("plugin_edit_start", { name: "word-tool", purpose: PURPOSE }, "start-" + done); return; }
      if (done === 1 || done === 3) {
        script.worktree = await worktreeOf();
        await cp(TEMPLATE, join(script.worktree, "bundles", "tool-bundle"), { recursive: true });
        await mkdir(dirname(join(script.worktree, script.enableList)), { recursive: true });
        await writeFile(join(script.worktree, script.enableList), "bundles:\n  - tool-bundle\noverrides: []\n");
        if (done === 3) {
          const file = join(script.worktree, "bundles", "tool-bundle", "plugins", "word-count", "plugin.ts");
          await writeFile(file, (await readFile(file, "utf8")).replace("统计一段文字的字符数", "统计一段文字有多长：字符数"));
        }
        await runGit(script.worktree, ["add", "-A"]);
        await runGit(script.worktree, ["commit", "-m", PURPOSE]);
        yield call("plugin_edit_submit", { name: "word-tool", summary: done === 1 ? "新增插件包 tool-bundle" : "说明写清楚一点" }, "submit-" + done); return;
      }
      if (done === 4) { yield call("word_count", { text: "one two three" }, "use"); return; }
      yield text("完成");
    })(),
  };
}

async function boot(dataRoot: string, workspace: string, attempt: LaunchAttempt, approvals: ApprovalRequest[], adapter: ReturnType<typeof scriptedAdapter>): Promise<BootedRuntimeProfile> {
  const capabilitySet = { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T };
  let submits = 0;
  const approvalBroker = { requestApproval: async (request: ApprovalRequest): Promise<ApprovalDecision> => {
    approvals.push(request);
    const decidedAt = new Date().toISOString();
    if (request.toolName !== "plugin_edit_submit") return { requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt, reason: "这个测试里只有提交修改会被问到" };
    return ++submits === 1
      ? { requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt, reason: "说明再写清楚一点" }
      : { requestId: request.requestId, kind: "once", decidedAt };
  } };
  const env = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet, approvalBroker, createArtifact: async () => { throw new Error("No artifacts in this test."); } };
  const readArtifact = async () => { throw new Error("No artifacts in this test."); };
  return bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment: env, services: {
      "host.approval": approvalBroker,
      ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "tmp"), model: "test", readArtifact }),
      "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter }] },
    } }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    launch: attempt.launch, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
    disabledPlugins: [],
  });
}

const cleanup: string[] = [];
let launched: LaunchResult<BootedRuntimeProfile> | undefined;
afterAll(async () => {
  await launched?.value.shutdown();
  resetRuntimeProcessGuardForTest();
  await Promise.all(cleanup.map(path => rm(path, { recursive: true, force: true })));
});

it("runs the plugin edit pipeline: start, write a bundle, submit, deny, submit again, approve, use the new tool, restart", async () => {
  resetRuntimeProcessGuardForTest();
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-evolution-data-"));
  cleanup.push(dataRoot);
  const workspace = join(dataRoot, "workspace");
  await mkdir(workspace, { recursive: true });
  const approvals: ApprovalRequest[] = [];
  const seen: string[][] = [];
  const script: Script = { phase: "develop", worktree: "", enableList: "harness.yml" };
  const runtimeOf = () => getService(launched!.value.context, AGENT_RUNTIME_SERVICE)!;
  const adapter = scriptedAdapter(script, seen, async () => {
    const view = await (await runtimeOf().pluginEdits()).inspect({ query: "edits" }, { sessionId: "local" });
    if (view.query !== "edits") throw new Error("harness_inspect edits returned another view");
    const edit = view.edits.find(edit => edit.name === "word-tool")!;
    await runGit(harnessPaths(dataRoot).repo, ["worktree", "add", "-b", edit.branch, edit.worktree, "main"]);
    return edit.worktree;
  });
  const launch = async () => { launched = await launchWithFallback({ dataRoot, customDisabled: false, boot: attempt => boot(dataRoot, workspace, attempt, approvals, adapter) }); };

  await launch();
  const sessions = getService(launched!.value.context, SESSION_RUNTIME_SERVICE)!;
  const roster = getService(launched!.value.context, serviceKey<RosterService>(ROSTER_SERVICE_ID))!;
  const agent = await roster.create({ name: "字数助手", description: "测试用的 Agent" });
  script.enableList = join("agents", agent.id, "harness.yml");
  await sessions.create("local", workspace, "agent", undefined, undefined, { agentId: agent.id });
  expect(await runtimeOf().runs.run("local", { agentRunId: "develop-run", content: "加一个字数统计工具", model: "test" })).toMatchObject({ outcome: "completed" });

  // The tool results, in order: start, the denied submit, start again, the approved submit, the new tool.
  const results = (await sessions.inspectEvents("local")).filter(event => event.type === "tool/result").map(event => JSON.stringify(event.data));
  expect(results).toHaveLength(5);
  expect(results[0]).toContain("修改 word-tool 登记成功");
  expect(results[1]).toContain("application: rejected");
  expect(results[1]).toContain("说明再写清楚一点");
  expect(results[3]).toContain("application: applied");
  expect(results[3]).toContain("effective: next-step");
  expect(results[3]).toContain(`目的：${PURPOSE}`);
  expect(results[4]).toContain("字符数 13，词数 3，行数 1");

  // One approval per submit, carrying the review; the tools' other calls asked nothing.
  expect(approvals.map(request => request.toolName)).toEqual(["plugin_edit_submit", "plugin_edit_submit"]);
  expect(approvals[0]?.review).toMatchObject({ kind: "plugin-edit", edit: expect.stringMatching(/word-tool$/), purpose: PURPOSE, effective: "next-step" });

  // The new tool shows up in the same turn, after the approved submit and not before.
  expect(seen.length).toBeGreaterThanOrEqual(4);
  expect(seen.slice(0, 4).every(names => !names.includes("word_count"))).toBe(true);
  expect(seen[4]).toContain("word_count");

  // `main` has the commit; the bundle is listed.
  const edits = await runtimeOf().pluginEdits();
  const history = await edits.inspect({ query: "history" }, { sessionId: "local" });
  expect(JSON.stringify(history)).toContain("说明写清楚一点");

  // The Host hands `harness_inspect` the `actspace-docs` folder, in the overview and in the runtime view.
  expect(await edits.inspect({})).toMatchObject({ query: "overview", docs: actspaceDocsRoot });
  expect(await edits.inspect({ query: "runtime" })).toMatchObject({ query: "runtime", paths: { docs: actspaceDocsRoot } });

  // The approved selection is the Agent's: the base has none.
  const approvedFor = await readApprovedState(dataRoot, agent.id);
  expect(approvedFor.approved?.bundles["tool-bundle"]).toBeTruthy();
  expect((await readApprovedState(dataRoot)).approved).toBeUndefined();

  // After a restart the approved bundle is loaded again for the Agent, with nothing pending.
  await launched!.value.shutdown();
  resetRuntimeProcessGuardForTest();
  script.phase = "idle";
  seen.length = 0;
  await launch();
  expect(launched!.level).toBe("builtin");
  const reopened = getService(launched!.value.context, SESSION_RUNTIME_SERVICE)!;
  await reopened.create("after-restart", workspace, "agent", undefined, undefined, { agentId: agent.id });
  expect(await runtimeOf().runs.run("after-restart", { content: "重启之后", model: "test" })).toMatchObject({ outcome: "completed" });
  expect(seen[0]).toContain("word_count");
}, 180_000);
