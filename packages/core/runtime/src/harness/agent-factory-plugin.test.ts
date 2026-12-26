import { MAIN_AGENT_FORM } from "../main-agent-form.js";
import { describe, expect, it, vi } from "vitest";
import { AgentScope } from "@actspace/scope";
import { ContributorRegistry, type PromptContributor } from "@actspace/prompt";
import { HostReadableFiles, canonicalizeFileResource, evaluateGlobalBoundary } from "@actspace/tool-runtime";
import { defineMainAgentForm } from "@actspace/agent";
import type { ToolRuntimeContract } from "@actspace/tool-runtime";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_REGISTRY_SERVICE } from "@actspace/agent";
import * as engineDriver from "@actspace/engine-driver";
import { clearEngineRecords, registerEngineRecord } from "@actspace/engine-runner";
import { CONTEXT_ASSEMBLY_SERVICE } from "@actspace/context-assembly";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { LLM_SERVICE } from "@actspace/llm-service";
import { PROMPT_RUNTIME_SERVICE } from "@actspace/prompt";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { CONTEXT_TEXTS_SERVICE_ID } from "@actspace/shared";
import { AGENT_RUNTIME_HOST_PORT, FACTORY_ROSTER_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { apply, composeHostReadablePath, composeSessionReadablePath, coordinatorInstructionsPath, createModeContributorActivation, mainAgentFormFor, registerMainAgentTools } from "./agent-factory-plugin.js";

function contributor(scope: AgentScope, id: string): PromptContributor {
  return { id, ownerPluginId: "test", scopeId: scope.identity.scopeId, kind: "prompt-section", layer: "core", order: 0, criticality: "required", resolve: () => ({ value: id }) };
}

describe("main Agent mode contributors", () => {
  it("replaces overlapping registrations on one AgentScope across Chat and Plan", async () => {
    const scope = new AgentScope("main:test");
    const registry = new ContributorRegistry();
    const resolve = vi.fn(async (key: "chat" | "workspace") => [contributor(scope, "core/identity"), contributor(scope, key)]);
    const activate = createModeContributorActivation(scope, registry, resolve);

    await activate("chat");
    await activate("plan");
    await activate("agent");
    await activate("chat");

    expect(registry.visible(scope).map(item => item.id)).toEqual(["chat", "core/identity"]);
    expect(resolve.mock.calls.map(([key]) => key)).toEqual(["chat", "workspace", "chat"]);
    await scope.dispose();
    expect(registry.visible(scope)).toEqual([]);
  });

  it("restores the prior mode if the next contributor set fails to register", async () => {
    const scope = new AgentScope("main:test");
    const registry = new ContributorRegistry();
    const activate = createModeContributorActivation(scope, registry, async key => key === "chat"
      ? [contributor(scope, "core/identity"), contributor(scope, "chat")]
      : [contributor(scope, "core/identity"), contributor(scope, "workspace"), contributor(scope, "workspace")]);

    await activate("chat");
    await expect(activate("plan")).rejects.toThrow("Duplicate scoped registration workspace");
    expect(registry.visible(scope).map(item => item.id)).toEqual(["chat", "core/identity"]);
    await activate("chat");
    await scope.dispose();
  });
});

describe("host-readable paths", () => {
  it("combines Session transcripts, background Bash logs and the exact-file list", () => {
    const files = new HostReadableFiles();
    files.add("/home/me/.codex/sessions/rollout-1.jsonl");
    const readable = composeHostReadablePath("/data", files);
    expect(readable("/data/sessions/s1/transcript.md")).toBe(true);
    expect(readable("/data/sessions/s1/bash-log/bash_1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed.log")).toBe(true);
    expect(readable("/home/me/.codex/sessions/rollout-1.jsonl")).toBe(true);
    for (const gated of ["/data/sessions/s1/journal.jsonl", "/data/sessions/s1/bash-log", "/data/sessions/s1/bash-log/other.log", "/home/me/.codex/sessions/rollout-2.jsonl", "/home/me/.codex/sessions"]) expect(readable(gated)).toBe(false);
    // Without a data root only the list applies.
    expect(composeHostReadablePath(undefined, files)("/data/sessions/s1/transcript.md")).toBe(false);
    expect(composeHostReadablePath(undefined, files)("/home/me/.codex/sessions/rollout-1.jsonl")).toBe(true);
  });

  it("lets a Session and its subagents read the external subagent records of its main Session", () => {
    const session = (sessionId: string, lineage: unknown = null) => ({ header: { sessionId, lineage } }) as never;
    const main = session("main"), child = session("child", { origin: "delegation", parentSessionId: "main" }), orphan = session("orphan", { origin: "delegation", parentSessionId: "gone" });
    const userFork = session("fork", { origin: "fork", parentSessionId: "main" });
    const records = new Map([["main", "/home/me/.codex/sessions/rollout-1.jsonl"], ["fork", "/home/me/.claude/projects/-w/f.jsonl"]]);
    const checked: string[] = [];
    const readable = composeSessionReadablePath(
      path => path === "/data/sessions/s1/transcript.md",
      id => (id === "main" ? main : undefined),
      (root, path) => { checked.push((root as { header: { sessionId: string } }).header.sessionId); return records.get((root as { header: { sessionId: string } }).header.sessionId) === path; },
    );
    expect(readable(main)("/home/me/.codex/sessions/rollout-1.jsonl")).toBe(true);
    // A subagent reads through its main Session's records.
    expect(readable(child)("/home/me/.codex/sessions/rollout-1.jsonl")).toBe(true);
    expect(readable(child)("/home/me/.codex/sessions/rollout-2.jsonl")).toBe(false);
    // The main Session is not open: nothing beyond the Host-readable files.
    expect(readable(orphan)("/home/me/.codex/sessions/rollout-1.jsonl")).toBe(false);
    expect(readable(orphan)("/data/sessions/s1/transcript.md")).toBe(true);
    // A user fork is a main Session of its own.
    expect(readable(userFork)("/home/me/.claude/projects/-w/f.jsonl")).toBe(true);
    expect(readable(userFork)("/home/me/.codex/sessions/rollout-1.jsonl")).toBe(false);
    expect(checked).toEqual(["main", "main", "main", "fork", "fork"]);
  });
});

describe("host-readable paths of an Agent's Session", () => {
  const session = (sessionId: string, lineage: unknown = null) => ({ header: { sessionId, lineage } }) as never;
  const owners = new Map([["base1", undefined], ["a1", "agt_a"], ["a2", "agt_a"], ["b1", "agt_b"]]);
  const roster = { ownerOf: (id: string) => owners.get(id) };
  const readableFor = (provided: typeof roster | undefined) => composeSessionReadablePath(composeHostReadablePath("/data", new HostReadableFiles()), () => undefined, () => false, () => provided);
  const transcript = (id: string) => `/data/sessions/${id}/transcript.md`;

  it("lets an Agent's Session read all of its own Agent's transcripts without approval, and no other Agent's", () => {
    const readable = readableFor(roster)(session("a1"));
    expect(readable(transcript("a1"))).toBe(true);
    expect(readable(transcript("a2"))).toBe(true);
    expect(readable(transcript("b1"))).toBe(false);
    expect(readable(transcript("base1"))).toBe(false);
    // Journals stay gated for everyone.
    expect(readable("/data/sessions/a2/journal.jsonl")).toBe(false);
  });

  it("keeps the base behavior for a base Session, with or without a roster", () => {
    for (const provided of [roster, undefined]) {
      const readable = readableFor(provided)(session("base1"));
      for (const id of ["a1", "b1", "base1"]) expect(readable(transcript(id))).toBe(true);
    }
    // No roster on this Host: an Agent's Session is not narrowed either.
    expect(readableFor(undefined)(session("a1"))(transcript("b1"))).toBe(true);
  });

  it("reads a subagent as the Agent of the Session it was delegated from", () => {
    const child = session("child1", { origin: "delegation", parentSessionId: "a1" });
    const readable = readableFor(roster)(child);
    expect(readable(transcript("a2"))).toBe(true);
    expect(readable(transcript("b1"))).toBe(false);
  });
});

describe("the coordinator's own Space instructions file", () => {
  const session = (sessionId: string, lineage: unknown = null) => ({ header: { sessionId, lineage } }) as never;
  async function space() {
    const root = await mkdtemp(join(tmpdir(), "space-rule-"));
    const home = join(root, "home", "spaces", "spc_a"), workspace = join(root, "work");
    await mkdir(home, { recursive: true });
    await mkdir(workspace);
    const path = join(home, "AGENTS.md");
    const contexts: Record<string, { role: "coordinator" | "worker"; archived: boolean; instructionsPath?: string }> = {
      lead: { role: "coordinator", archived: false, instructionsPath: path },
      member: { role: "worker", archived: false, instructionsPath: path },
    };
    const check = (id: string, lineage?: unknown) => coordinatorInstructionsPath(session(id, lineage), sessionId => contexts[sessionId]);
    /** What the permission engine decides for a file tool call of this session, in the default mode. */
    const decide = async (id: string, file: string, access: "read" | "write" | "delete") =>
      evaluateGlobalBoundary("default", workspace, [await canonicalizeFileResource(file, access, workspace)], undefined, check(id)).kind;
    return { root, home, path, contexts, check, decide, close: () => rm(root, { recursive: true, force: true }) };
  }

  it("lets the coordinator read and write that one file without a scope approval, before and after it exists", async () => {
    const f = await space();
    try {
      // Not there yet: write_file creates it.
      expect(await f.decide("lead", f.path, "write")).toBe("pass");
      await writeFile(f.path, "- Reply in English\n");
      expect(await f.decide("lead", f.path, "read")).toBe("pass");
      expect(await f.decide("lead", f.path, "write")).toBe("pass");
    } finally { await f.close(); }
  });

  it("still asks for a delete, for every other file of the Space directory, and for another Space's file", async () => {
    const f = await space();
    try {
      await writeFile(f.path, "rules");
      await writeFile(join(f.home, "space.json"), "{}");
      expect(await f.decide("lead", f.path, "delete")).toBe("ask");
      expect(await f.decide("lead", join(f.home, "space.json"), "read")).toBe("ask");
      expect(await f.decide("lead", join(f.home, "space.json"), "write")).toBe("ask");
      expect(await f.decide("lead", join(f.home, "notes.md"), "write")).toBe("ask");
      const other = join(f.root, "home", "spaces", "spc_b");
      await mkdir(other);
      expect(await f.decide("lead", join(other, "AGENTS.md"), "write")).toBe("ask");
    } finally { await f.close(); }
  });

  it("asks members, child sessions, sessions outside a Space, and the coordinator of an archived Space", async () => {
    const f = await space();
    try {
      await writeFile(f.path, "rules");
      for (const access of ["read", "write"] as const) {
        expect(await f.decide("member", f.path, access)).toBe("ask");
        expect(await f.decide("plain", f.path, access)).toBe("ask");
      }
      const canonical = (await canonicalizeFileResource(f.path, "write", f.root)).canonicalPath;
      expect(f.check("lead")(canonical, "write")).toBe(true);
      expect(f.check("lead", { origin: "delegation", parentSessionId: "lead" })(canonical, "write")).toBe(false);
      expect(f.check("lead", { origin: "fork", parentSessionId: "lead" })(canonical, "write")).toBe(false);
      f.contexts.lead = { ...f.contexts.lead, archived: true };
      expect(await f.decide("lead", f.path, "write")).toBe("ask");
      // Another Host's context carries no path.
      f.contexts.lead = { role: "coordinator", archived: false };
      expect(await f.decide("lead", f.path, "write")).toBe("ask");
    } finally { await f.close(); }
  });

  it.skipIf(process.platform === "win32")("never follows a link put in place of the file", async () => {
    const f = await space();
    try {
      const target = join(f.root, "elsewhere.md");
      await writeFile(target, "secret");
      await symlink(target, f.path);
      // Reading resolves the link first, so the real file is outside the exception; writing through a link is refused outright.
      expect(await f.decide("lead", f.path, "read")).toBe("ask");
      await expect(f.decide("lead", f.path, "write")).rejects.toMatchObject({ failure: { code: "SYMLINK_TARGET_DENIED" } });
    } finally { await f.close(); }
  });
});

describe("main Agent tools from run-time members", () => {
  const form = defineMainAgentForm([
    { id: "test.read", version: 1, required: true, toolNames: ["read_file"] },
    { id: "test.remote", version: 1, required: false, toolNames: [], dynamicTools: true },
  ]);
  function fakeRuntime(initial: readonly { name: string; pluginId: string }[]) {
    let definitions = [...initial];
    const listeners = new Set<() => void>();
    const runtime = { registry: { listRegisteredDefinitions: () => definitions, onChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } } as unknown as ToolRuntimeContract;
    return { runtime, set: (next: typeof definitions) => { definitions = [...next]; for (const listener of [...listeners]) listener(); } };
  }
  const names = (scope: AgentScope) => scope.tools.entries().map(entry => entry.id).sort();

  it("shows the tools a dynamic member registers, follows the registry, and ignores other plugins' tools", async () => {
    const fake = fakeRuntime([{ name: "read_file", pluginId: "test.read" }, { name: "remote_a", pluginId: "test.remote" }, { name: "stranger", pluginId: "test.other" }]);
    const scope = new AgentScope("main:dynamic");
    registerMainAgentTools(form, scope, fake.runtime);
    expect(names(scope)).toEqual(["read_file", "remote_a"]);
    fake.set([{ name: "read_file", pluginId: "test.read" }, { name: "remote_b", pluginId: "test.remote" }]);
    expect(names(scope)).toEqual(["read_file", "remote_b"]);
    fake.set([{ name: "read_file", pluginId: "test.read" }]);
    expect(names(scope)).toEqual(["read_file"]);
    await scope.dispose();
    expect(scope.tools.entries()).toEqual([]);
  });

  it("narrows the dynamic tools per session and follows a change in what the filter reads", async () => {
    const fake = fakeRuntime([{ name: "read_file", pluginId: "test.read" }, { name: "remote_a", pluginId: "test.remote" }, { name: "remote_b", pluginId: "test.remote" }]);
    let allowed = new Set(["remote_a"]);
    const listeners = new Set<() => void>();
    const scope = new AgentScope("main:narrowed");
    registerMainAgentTools(form, scope, fake.runtime, { visible: definition => allowed.has(definition.name), onChange: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    expect(names(scope)).toEqual(["read_file", "remote_a"]);
    allowed = new Set(["remote_b"]);
    for (const listener of [...listeners]) listener();
    expect(names(scope)).toEqual(["read_file", "remote_b"]);
    allowed = new Set();
    for (const listener of [...listeners]) listener();
    expect(names(scope)).toEqual(["read_file"]);
    await scope.dispose();
    expect(listeners.size).toBe(0);
  });

  it("gives every dynamic tool to a session when no filter is given (ordinary sessions are unchanged)", async () => {
    const fake = fakeRuntime([{ name: "remote_a", pluginId: "test.remote" }, { name: "remote_b", pluginId: "test.remote" }]);
    const scope = new AgentScope("main:ordinary");
    registerMainAgentTools(form, scope, fake.runtime);
    expect(names(scope)).toEqual(["remote_a", "remote_b"]);
    await scope.dispose();
  });

  it("does not expose tools of a plugin that is not a dynamic member (a Host without the hand)", async () => {
    const fake = fakeRuntime([{ name: "read_file", pluginId: "test.read" }, { name: "remote_a", pluginId: "test.remote" }]);
    const scope = new AgentScope("main:static");
    registerMainAgentTools(defineMainAgentForm([{ id: "test.read", version: 1, required: true, toolNames: ["read_file"] }]), scope, fake.runtime);
    expect(names(scope)).toEqual(["read_file"]);
    await scope.dispose();
  });
});

describe("main Agent form by Space role", () => {
  const delegation = ["agent", "agent_claude_code", "agent_codex", "agent_fork", "list_subagent_models", "send_message"];
  const names = (viewer: Parameters<typeof mainAgentFormFor>[1]) => mainAgentFormFor(MAIN_AGENT_FORM, viewer, true).members.flatMap(member => member.toolNames);

  it("takes every subagent tool, external engines included, from the Space coordinator and keeps the shared task tools", () => {
    const coordinator = names({ kind: "coordinator", spaceId: "spc_a" });
    expect(names({ kind: "ordinary" }).filter(name => !coordinator.includes(name)).sort()).toEqual(delegation);
    expect(coordinator).toEqual(expect.arrayContaining(["task_list", "task_output", "task_stop", "read_file", "bash"]));
  });

  it("leaves ordinary sessions, members and delegated sessions with the whole form", () => {
    for (const kind of ["ordinary", "none"] as const) expect(mainAgentFormFor(MAIN_AGENT_FORM, { kind }, true)).toBe(MAIN_AGENT_FORM);
  });
});

describe("engine record paths", () => {
  const session = (sessionId: string, extra: Record<string, unknown> = {}) => ({ header: { sessionId, lineage: null, ...extra } }) as never;
  const readableFor = (id: string, extra: Record<string, unknown> = {}) => composeSessionReadablePath(composeHostReadablePath("/data", new HostReadableFiles()), () => undefined, () => false)(session(id, extra));

  it("lets the Session itself, its Space and the main Session that dispatched it read the exact record file, and no one else", () => {
    clearEngineRecords();
    const unregister = registerEngineRecord("/home/me/.codex/sessions/rollout-9.jsonl", { sessionId: "eng", spaceId: "spc_1", parentSessionId: "main1" });
    expect(readableFor("eng")("/home/me/.codex/sessions/rollout-9.jsonl")).toBe(true);
    expect(readableFor("coord", { space: { spaceId: "spc_1" } })("/home/me/.codex/sessions/rollout-9.jsonl")).toBe(true);
    expect(readableFor("main1")("/home/me/.codex/sessions/rollout-9.jsonl")).toBe(true);
    expect(readableFor("other", { space: { spaceId: "spc_2" } })("/home/me/.codex/sessions/rollout-9.jsonl")).toBe(false);
    // Only the exact file, not its directory or a sibling.
    expect(readableFor("eng")("/home/me/.codex/sessions")).toBe(false);
    expect(readableFor("eng")("/home/me/.codex/sessions/rollout-10.jsonl")).toBe(false);
    unregister();
    expect(readableFor("eng")("/home/me/.codex/sessions/rollout-9.jsonl")).toBe(false);
  });
});

describe("engine Agent dispatch", () => {
  it("hands the turn of an engine Agent's Session to the runner; a missing CLI fails the turn with the reason and never falls back to the ActSpace loop", async () => {
    const root = await mkdtemp(join(tmpdir(), "factory-engine-"));
    const registry = createCoreCodecRegistry();
    const storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "factory-engine", registry });
    const store = new SessionStore({ registry }, storage);
    // An empty PATH still allows login-shell and NVM discovery. Keep this missing-CLI case local.
    const reason = "本机没有找到 codex 命令";
    const detect = vi.fn(async () => ({ available: false as const, reason }));
    const detector = vi.spyOn(engineDriver, "createEngineDetector").mockReturnValue({ detect });
    try {
      const session = await store.create({
        sessionId: "eng-1", createdAt: new Date().toISOString(), cwd: root, lineage: null,
        createdWith: { profileId: "t", presetId: "actspace.main", agentFormId: "actspace.main", agentFormVersion: 1, agentCompositionDigest: "x", agentMembers: [], initialAgentMode: "agent", runtimeContractVersion: "actspace.runtime.v2", manifestDigest: "x", plugins: [], codecSetDigest: registry.digest },
      } as never);
      const published = vi.fn();
      const unusable = new Proxy({}, { get: () => { throw new Error("the ActSpace loop must not be touched"); } });
      const services = new Map<string, unknown>([
        [AGENT_RUNTIME_HOST_PORT.id, { agentForm: {}, workspaceRoot: root, toolEnvironment: { permissionMode: "default" }, onLiveEvent: () => undefined }],
        [AGENT_REGISTRY_SERVICE.id, { publish: published }],
        [SESSION_RUNTIME_SERVICE.id, { snapshot: () => ({ ownerAgentId: "agt_codex" }), getOpen: () => undefined }],
        [LLM_SERVICE.id, unusable], [TOOL_RUNTIME_SERVICE.id, unusable], [PROMPT_RUNTIME_SERVICE.id, unusable],
        [CONTEXT_ENGINE_SERVICE.id, unusable], [CONTEXT_ASSEMBLY_SERVICE.id, unusable], [CONTEXT_TEXTS_SERVICE_ID, { get: () => "" }],
        [FACTORY_ROSTER_SERVICE.id, { ownerOf: () => "agt_codex", get: async (id: string) => ({ id, name: "Codex", engine: "codex" }) }],
      ]);
      const ctx = { get: (id: string) => services.get(id), provide: (id: string, value: unknown) => { services.set(id, value); } } as never;
      apply(ctx);
      const factory = services.get("agent.run-factory") as { create(input: unknown): Promise<{ execute(): Promise<{ outcome: string; value: { reason: string; error?: string } }>; dispose(): Promise<void> }> };
      const run = await factory.create({
        session, runId: "run-1", scope: new AgentScope("run"), configuration: { mode: "agent" }, signal: new AbortController().signal,
        initial: { taskId: "msg-1", content: "hello" }, hasPendingSupplements: () => false, claimSupplements: async () => ({ tasks: [] }),
      });
      const result = await run.execute();
      await run.dispose();
      expect(result.outcome).toBe("failed");
      expect(result.value.reason).toBe("failed");
      expect(detect).toHaveBeenCalledWith("codex");
      expect(result.value.error).toBe(reason);
      expect(published).not.toHaveBeenCalled();
      await session.flush();
      const events = (await store.inspect("eng-1")).events.map(event => event.type);
      expect(events).toEqual(["turn/start", "user/message", "turn/end"]);
    } finally {
      detector.mockRestore();
      await storage.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

it("rejects a server roster entry as the owner of a local run before claiming input", async () => {
  const root = await mkdtemp(join(tmpdir(), "factory-server-"));
  const registry = createCoreCodecRegistry();
  const storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "factory-server", registry });
  const store = new SessionStore({ registry }, storage);
  const session = await store.create({
    sessionId: "srv-1", createdAt: new Date().toISOString(), cwd: root, lineage: null,
    createdWith: { profileId: "t", presetId: "actspace.main", agentFormId: "actspace.main", agentFormVersion: 1, agentCompositionDigest: "x", agentMembers: [], initialAgentMode: "agent", runtimeContractVersion: "actspace.runtime.v2", manifestDigest: "x", plugins: [], codecSetDigest: registry.digest },
  } as never);
  const unusable = new Proxy({}, { get: () => { throw new Error("the ActSpace loop must not be touched"); } });
  const services = new Map<string, unknown>([
    [AGENT_RUNTIME_HOST_PORT.id, { agentForm: {}, workspaceRoot: root, toolEnvironment: { permissionMode: "default" }, onLiveEvent: () => undefined }],
    [AGENT_REGISTRY_SERVICE.id, { publish: vi.fn() }],
    [SESSION_RUNTIME_SERVICE.id, { snapshot: () => ({ ownerAgentId: "agt_srv_h1" }), getOpen: () => undefined }],
    [LLM_SERVICE.id, unusable], [TOOL_RUNTIME_SERVICE.id, unusable], [PROMPT_RUNTIME_SERVICE.id, unusable],
    [CONTEXT_ENGINE_SERVICE.id, unusable], [CONTEXT_ASSEMBLY_SERVICE.id, unusable], [CONTEXT_TEXTS_SERVICE_ID, { get: () => "" }],
    [FACTORY_ROSTER_SERVICE.id, { ownerOf: () => "agt_srv_h1", get: async (id: string) => ({ id, name: "Ubuntu", server: { hostId: "h1" } }) }],
  ]);
  const ctx = { get: (id: string) => services.get(id), provide: (id: string, value: unknown) => { services.set(id, value); } } as never;
  apply(ctx);
  const factory = services.get("agent.run-factory") as { create(input: unknown): Promise<{ execute(): Promise<{ outcome: string; value: { reason: string; steps: number; error?: string } }>; dispose(): Promise<void> }> };
  const claimed = vi.fn(async () => ({ tasks: [] }));
  try {
    await expect(factory.create({ session, runId: "run-1", scope: new AgentScope("run"), configuration: { mode: "agent" },
      signal: new AbortController().signal, initial: { taskId: "msg-1", content: "hello" },
      hasPendingSupplements: () => false, claimSupplements: claimed })).rejects.toThrow("所属 Space");
    expect(claimed).not.toHaveBeenCalled();
    await session.flush();
    expect((await store.inspect("srv-1")).events).toEqual([]);
  } finally {
    await storage.close();
    await rm(root, { recursive: true, force: true });
  }
});
