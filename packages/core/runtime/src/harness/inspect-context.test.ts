import { runGit } from "@actspace/harness-repo";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { getService, inspectCordisAdmission, serviceKey } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { CONTEXT_TEXTS_SERVICE_ID, HARNESS_EVOLUTION_SERVICE_ID, ROSTER_SERVICE_ID, type ContextTextsService, type HarnessEvolutionService, type RosterService } from "@actspace/shared";
import type { PluginEdits } from "@actspace/plugin-manager";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";
import { agentsPort } from "./agent-runtime-plugin.js";
import { createPluginEdits } from "./plugin-edits-host.js";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { readApprovedState, writeApprovedState } from "@actspace/boot";
import { AgentApplication } from "@actspace/agent-service";

it("inspects the same private tool text used by a roster Agent and a newly grown local Worker, without falling back when unloaded", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-inspect-context-"));
  const workspace = join(dataRoot, "workspace"); await mkdir(workspace, { recursive: true });
  const requests: LlmAdapterDispatchInput["request"][] = [];
  const errors: unknown[] = [];
  const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "inspect-context" };
  let profile: BootedRuntimeProfile | undefined;
  let writer: PluginEdits | undefined;
  try {
    resetRuntimeProcessGuardForTest();
    const toolEnvironment = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
    profile = await bootProfileRuntime({ host, dataRoot, toolEnvironment, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
      hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment, services: {
        ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "tmp"), model: "test", readArtifact: async () => { throw new Error("unused"); } }),
        "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "test", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
          requests.push(input.request);
          yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "done" }] };
        })() } }] },
      } }), cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() }, launch: { level: "builtin", refreshed: true },
    });
    const runtime = getService(profile.context, AGENT_RUNTIME_SERVICE)!;
    const sessions = getService(profile.context, SESSION_RUNTIME_SERVICE)!;
    // Missing-Session panels stay empty; an entry read without a projection keeps the engine's stale-revision error.
    const application = new AgentApplication(profile.context, "missing-context-regression");
    await expect(application.readContextProjection("missing-session")).resolves.toBeNull();
    await expect(application.readContextEntryText("missing-session", "main:missing-session", "missing-entry", 1, "missing-generation")).rejects.toThrow("Context revision stale; reload the panel.");
    await expect(runtime.contextTextsForSession("missing-session")).rejects.toThrow();
    const roster = getService(profile.context, serviceKey<RosterService>(ROSTER_SERVICE_ID))!;
    const hostTexts = getService(profile.context, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID))!;
    // Write through the real merge/approval flow; read through Runtime's actual tool-facing inspector.
    writer = createPluginEdits(runtime, { approve: async () => ({ approved: true }), agents: agentsPort(profile.context, sessions), contextTexts: () => hostTexts, onError: error => errors.push(error) });
    await writer.open();
    const inspector = await runtime.pluginEdits();
    const global = await roster.create({ name: "Y", description: "private text", model: { model: "test:model", thinking: null } });
    const id = "tool/read_file/description";
    const baseText = hostTexts.entry(id)!.finalText;
    for (const kind of ["global", "local"] as const) {
      const sessionId = `inspect-${kind}`;
      await sessions.create(sessionId, workspace, "agent", undefined, undefined, kind === "global" ? { agentId: global.id } : undefined);
      const { record, repo: mainRepo } = await writer.start({ name: `inspect-${kind}`, purpose: "append private tool guidance", sessionId });
      await runGit(mainRepo, ["worktree", "add", "-b", record.branch, record.worktree, "main"]);
      const marker = `INSPECT_${kind.toUpperCase()}_PRIVATE_GUIDANCE`;
      const file = join(record.worktree, `agents/${record.agentId}/context/tool/read_file/description.md`);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `---\nmode: append\n---\n${marker}\n`);
      for (const entryId of ["message/subagent/unknown-agent", "message/background-task/lost-command", "message/plugin-edit/load-failed"]) {
        const path = join(record.worktree, `agents/${record.agentId}/context/${entryId}.md`);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, `---\nmode: append\n---\nHOST_${kind}_PRIVATE\n`);
      }
      await runGit(record.worktree, ["add", "-A"]);
      await runGit(record.worktree, ["commit", "-m", "private guidance"]);
      expect(await writer.submit(record.displayName ?? record.name, "private guidance", {}, {}, { sessionId })).toMatchObject({ application: "applied" });
      const agentId = sessions.snapshot(sessions.getOpen(sessionId)!).ownerAgentId!;
      expect(agentId).toBe(record.agentId);
      if (kind === "local") expect(await roster.get(agentId)).toMatchObject({ scope: { session: sessionId } });
      expect(runtime.harnesses.running(agentId)).toBeUndefined();
      const before = requests.length;
      const detached = await inspector.inspectContextTexts(agentId);
      expect(runtime.harnesses.users(agentId)).toBe(0);
      expect(detached?.entry(id)?.finalText).toContain(marker);
      expect(await inspector.inspect({ query: "context", entry: id }, { sessionId })).toMatchObject({ entry: { finalText: expect.stringContaining(marker) } });
      expect(await inspector.inspect({}, { sessionId })).toMatchObject({ context: { modified: 4 } });
      expect(runtime.harnesses.users(agentId)).toBe(0);
      expect(requests).toHaveLength(before);
      expect(await runtime.runs.run(sessionId, { content: "Check the workspace.", model: "test" })).toMatchObject({ outcome: "completed" });
      const actual = requests.at(-1)!.tools.find(tool => tool.name === "read_file")!.description;
      expect(actual).toContain(marker);
      const exact = await inspector.inspect({ query: "context", entry: id }, { sessionId });
      expect(exact.query).toBe("context");
      if (exact.query !== "context") throw new Error("Expected context view");
      expect(exact.entry?.finalText).toBe(actual);
      expect(exact.entry?.contributions).toEqual([expect.objectContaining({ text: expect.stringContaining(marker), active: true })]);
      expect(await inspector.inspect({}, { sessionId })).toMatchObject({ context: { modified: 4, resident: { used: marker.length + 1 } } });
      const evolution = getService(profile.context, serviceKey<HarnessEvolutionService>(HARNESS_EVOLUTION_SERVICE_ID))!;
      expect(await evolution.overview({ agentId })).toMatchObject({ resident: { used: marker.length + 1, limit: 8000 } });
      expect(hostTexts.entry(id)!.finalText).toBe(baseText);
      const base = await inspector.inspect({ query: "context", entry: id });
      expect(base.query === "context" && base.entry?.finalText).toBe(baseText);
      // Host-owned background registries must render for the destination Session, too.
      const unknown = await runtime.subagents.sendMessage({ sessionId, agentId: "missing-child", message: "hello" });
      expect(JSON.stringify(unknown)).toContain(`HOST_${kind}_PRIVATE`);
      const session = sessions.getOpen(sessionId)!;
      await session.append(coreEvent("background/task", { op: "start", taskId: `lost-${kind}`, kind: "bash", callId: "call", description: "interrupted task", startedAt: new Date().toISOString() }));
      await runtime.backgroundTasks.reconcile(session);
      expect(JSON.stringify(session.journal.latestEvents(["agent/inbox/spliced"]))).toContain(`HOST_${kind}_PRIVATE`);
      const state = await readApprovedState(dataRoot, agentId);
      await writeApprovedState(dataRoot, { ...state, notices: [{ at: new Date().toISOString(), edit: `notice-${kind}`, sessionId, status: "apply-failed", template: { id: "message/plugin-edit/load-failed", variables: { edit: "test", message: "failed", details: "" } } }] }, agentId);
      await runtime.deliverRestartNotices();
      expect(JSON.stringify(session.journal.latestEvents(["agent/inbox/spliced"]))).toContain(`notice-${kind}`);
      expect(JSON.stringify(session.journal.latestEvents(["agent/inbox/spliced"]))).toContain(`HOST_${kind}_PRIVATE`);
      const evaluation = { at: new Date().toISOString(), edit: `evaluation-${kind}`, sessionId, status: "evaluation-worse" as const, text: "Review the evaluation" };
      for (let delivery = 0; delivery < 2; delivery++) {
        // The second write simulates a crash after flushing the inbox but before clearing approved state.
        await writeApprovedState(dataRoot, { ...state, notices: [evaluation] }, agentId);
        await runtime.deliverRestartNotices();
        expect((await readApprovedState(dataRoot, agentId)).notices ?? []).toEqual([]);
        const mail = session.journal.events.filter(event => event.type === "agent/inbox/spliced" && JSON.stringify(event.data).includes(evaluation.edit));
        expect(mail).toMatchObject([{ data: { source: "task_notification", notice: { kind: "evaluation", status: "evaluation-worse" } } }]);
      }
    }
    const globalAfterLocal = await inspector.inspect({ query: "context", entry: id }, { sessionId: "inspect-global" });
    expect(globalAfterLocal.query === "context" && globalAfterLocal.entry?.finalText).toContain("INSPECT_GLOBAL_PRIVATE_GUIDANCE");
    expect(JSON.stringify(globalAfterLocal)).not.toContain("INSPECT_LOCAL_PRIVATE_GUIDANCE");
    expect(errors).toEqual([]);
  } finally {
    await writer?.close(); await profile?.shutdown(); resetRuntimeProcessGuardForTest(); await rm(dataRoot, { recursive: true, force: true });
  }
}, 60_000);
