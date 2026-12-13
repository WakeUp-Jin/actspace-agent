import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HOST_APPLICATION_SERVICE } from "@actspace/agent-host";
import { getService, inspectCordisAdmission } from "@actspace/cordis-adapter";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { STATS_READ_MODEL_SERVICE } from "@actspace/stats-read-model";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest } from "./boot.js";
import { createRuntimeHostServices } from "./host-services.js";

it("titles a real Host session in the background and publishes the journal change to list readers", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-title-"));
  const host = { hostKind: "host" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };
  const env = { workspaceRoot: root, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
  const ports = Object.fromEntries(["web-tools", "image-generation", "image-inspection", "deep-search", "document"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}), available: () => true }]));
  const utility: LlmAdapterDispatchInput[] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const adapter = { adapterVersion: "test", dispatch: async (call: LlmAdapterDispatchInput) => (async function* () {
    const title = call.request.routeId === "utility";
    if (title) { utility.push(call); await pending; }
    yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: title ? "“园艺计划”" : "done" }] };
  })() };
  const routes = ["default", "utility"].map(routeId => ({ routeId, providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter }));
  let profile: Awaited<ReturnType<typeof bootProfileRuntime>> | undefined;
  try {
    profile = await bootProfileRuntime({ host, dataRoot: root, toolEnvironment: env, composition: createProfileComposition(RUNTIME_PROFILE_IDS.host, host), harnessStats: false,
      hostServices: createRuntimeHostServices({ descriptor: host, dataRoot: root, workspaceRoot: root, toolEnvironment: env, services: {
        ...ports, "actspace.host.remote": {}, "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes },
      } }), cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    });
    const app = getService(profile.context, HOST_APPLICATION_SERVICE)!;
    const stats = getService(profile.context, STATS_READ_MODEL_SERVICE)!;
    const { sessionId } = await app.createMainSession("title-session", root, "chat");
    const updates: string[] = [];
    const unsubscribe = app.subscribeSessionProjection(update => { if (update.sessionId === sessionId) updates.push(update.event.type); });
    try {
      await app.submitTask(sessionId, "first", { kind: "composer-task", original: { userInput: "怎么种花？" }, prepared: [{ type: "text", text: "不要给标题模型的附带材料" }] });
      await vi.waitFor(() => expect(utility).toHaveLength(1), { timeout: 5000 });
      expect(utility[0]!.request.messages).toEqual([
        { role: "system", content: expect.stringContaining("conversation title") }, { role: "user", content: "怎么种花？" },
      ]);
      await vi.waitFor(() => expect(updates).toContain("turn/end"), { timeout: 5000 });
      expect((await app.inspectSession(sessionId)).metadata.title).toBeNull();
      await vi.waitFor(async () => expect((await stats.getSessionPage({})).items).toContainEqual(expect.objectContaining({ id: sessionId })), { timeout: 5000 });
      await app.submitTask(sessionId, "second", "还有呢？");
      finish();
      await vi.waitFor(() => expect(updates).toContain("session/title-set"), { timeout: 5000 });
      await vi.waitFor(async () => expect((await app.listSessions()).find(item => item.sessionId === sessionId)?.metadata.title).toBe("园艺计划"));
      await vi.waitFor(async () => expect((await stats.getSessionPage({})).items).toContainEqual(expect.objectContaining({ id: sessionId, title: "园艺计划" })), { timeout: 5000 });
      expect(await app.latestSessionEvent(sessionId, "llm/auxiliary-end")).toMatchObject({ data: { purpose: "session-title", status: "completed" } });
      expect(utility).toHaveLength(1);
    } finally { unsubscribe(); }
  } finally {
    finish();
    await profile?.shutdown();
    resetRuntimeProcessGuardForTest();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
