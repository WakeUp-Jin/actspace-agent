import { runGit } from "@actspace/harness-repo";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { getService, inspectCordisAdmission } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { readApprovedState } from "@actspace/boot";
import type { ContextTextsService } from "@actspace/shared";
import type { PluginEdits } from "@actspace/plugin-manager";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";
import { launchWithFallback, type LaunchAttempt } from "../startup/launch.js";
import { createPluginEdits } from "./plugin-edits-host.js";

it("applies and restarts a pure context bundle with the official default-Harness context-files plugin", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-real-context-bundle-"));
  const workspace = join(dataRoot, "workspace"); await mkdir(workspace, { recursive: true });
  const marker = "V3 context bundle: perform the read-only check first.";
  const requests: string[] = [];
  const errors: unknown[] = [];
  const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "context-bundle" };
  let profile: BootedRuntimeProfile | undefined;
  let edits: PluginEdits | undefined;
  async function boot(attempt: LaunchAttempt) {
    const approvalBroker = { requestApproval: async (request: { requestId: string }) => ({ requestId: request.requestId, kind: "once" as const, decidedAt: new Date().toISOString() }) };
    const toolEnvironment = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, approvalBroker, createArtifact: async () => { throw new Error("unused"); } };
    return bootProfileRuntime({ host, dataRoot, toolEnvironment, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
      hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment, services: {
        "host.approval": approvalBroker,
        ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "tmp"), model: "test", readArtifact: async () => { throw new Error("unused"); } }),
        "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "test", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
          requests.push(JSON.stringify(input.request));
          yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "done" }] };
        })() } }] },
      } }), cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
      launch: attempt.launch, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
    });
  }
  async function launch() {
    resetRuntimeProcessGuardForTest();
    const launched = await launchWithFallback({ dataRoot, customDisabled: false, boot });
    profile = launched.value;
    const runtime = getService(profile.context, AGENT_RUNTIME_SERVICE)!;
    const texts = profile.context.get!("context.texts") as ContextTextsService;
    edits = createPluginEdits(runtime, { approve: async () => ({ approved: true }), contextTexts: () => texts, onError: error => errors.push(error) });
    await edits.open();
    return { runtime, texts };
  }
  async function request(sessionId: string) {
    const sessions = getService(profile!.context, SESSION_RUNTIME_SERVICE)!;
    await sessions.create(sessionId, workspace, "agent");
    const offset = requests.length;
    expect(await getService(profile!.context, AGENT_RUNTIME_SERVICE)!.runs.run(sessionId, { content: "Check the workspace.", model: "test" })).toMatchObject({ outcome: "completed" });
    return requests.slice(offset).join("\n");
  }
  try {
    const first = await launch();
    expect(await request("before-context")).not.toContain(marker);
    await expect.poll(() => first.runtime.harnesses.users()).toBe(0);
    const { record, repo: mainRepo } = await edits!.start({ name: "texts", purpose: "append check guidance", sessionId: "before-context" });
    await runGit(mainRepo, ["worktree", "add", "-b", record.branch, record.worktree, "main"]);
    const bundleRoot = join(record.worktree, "bundles/texts"); await mkdir(join(bundleRoot, "context"), { recursive: true });
    await writeFile(join(bundleRoot, "package.json"), JSON.stringify({ name: "texts", version: "1", type: "module", description: "context only" }));
    await writeFile(join(bundleRoot, "patch.yml"), "[]\n");
    await writeFile(join(bundleRoot, "context/system.md"), `---\nmode: append\n---\n${marker}\n`);
    await writeFile(join(record.worktree, "harness.yml"), "bundles:\n  - texts\noverrides: []\n");
    await runGit(record.worktree, ["add", "-A"]);
    await runGit(record.worktree, ["commit", "-m", "private guidance"]);
    expect(await edits!.submit("texts", "append check guidance", {})).toMatchObject({ effective: "idle" });
    await expect.poll(() => first.texts.entry("system/bundle/texts")?.finalText).toContain(marker);
    const approved = (await readApprovedState(dataRoot)).approved!;
    expect(approved.bundles.texts).toBeTruthy();
    expect(first.runtime.harnesses.startupReport()?.skipped).toEqual([]);
    expect(await request("after-context")).toContain(marker);
    await edits!.close(); edits = undefined;
    await profile!.shutdown(); profile = undefined;

    const restarted = await launch();
    expect(restarted.runtime.harnesses.startupReport()).toMatchObject({ level: "approved", commit: approved.commit, skipped: [] });
    expect(restarted.runtime.harnesses.startupReport()?.builtinOnly).toBeUndefined();
    expect(restarted.runtime.harnesses.inspect().current!.description.artifactIds).toContain(approved.bundles.texts);
    expect(restarted.texts.entry("system/bundle/texts")?.finalText).toContain(marker);
    expect(await request("after-restart")).toContain(marker);
    await expect.poll(() => restarted.runtime.harnesses.users()).toBe(0);
    const disable = await edits!.start({ name: "disable-texts", purpose: "remove guidance", sessionId: "after-restart" });
    await runGit(disable.repo, ["worktree", "add", "-b", disable.record.branch, disable.record.worktree, "main"]);
    await writeFile(join(disable.record.worktree, "harness.yml"), "bundles: []\noverrides: []\n");
    await runGit(disable.record.worktree, ["add", "-A"]);
    await runGit(disable.record.worktree, ["commit", "-m", "disable"]);
    expect(await edits!.submit("disable-texts", "disable context bundle", {})).toMatchObject({ effective: "idle" });
    await expect.poll(() => restarted.texts.entry("system/bundle/texts")).toBeUndefined();
    expect(await request("after-disable")).not.toContain(marker);
    expect(errors).toEqual([]);
  } finally {
    await edits?.close(); await profile?.shutdown(); resetRuntimeProcessGuardForTest(); await rm(dataRoot, { recursive: true, force: true });
  }
}, 60_000);
