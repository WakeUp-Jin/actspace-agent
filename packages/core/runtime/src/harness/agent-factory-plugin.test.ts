import { describe, expect, it, vi } from "vitest";
import { AgentScope } from "@actspace/scope";
import { ContributorRegistry, type PromptContributor } from "@actspace/prompt";
import { HostReadableFiles } from "@actspace/tool-runtime";
import { defineMainAgentForm } from "@actspace/agent";
import type { ToolRuntimeContract } from "@actspace/tool-runtime";
import { composeHostReadablePath, composeSessionReadablePath, createModeContributorActivation, registerMainAgentTools } from "./agent-factory-plugin.js";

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

describe("main Agent tools from run-time members", () => {
  const form = defineMainAgentForm([
    { id: "test.read", version: 1, required: true, toolNames: ["read_file"] },
    { id: "test.remote", version: 1, required: false, toolNames: [], dynamicTools: true },
  ]);
  function fakeRuntime(initial: readonly { name: string; pluginId: string }[]) {
    let definitions = [...initial];
    const listeners = new Set<() => void>();
    const runtime = { registry: { listDefinitions: () => definitions, onChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } } as unknown as ToolRuntimeContract;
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

  it("does not expose tools of a plugin that is not a dynamic member (a Host without the hand)", async () => {
    const fake = fakeRuntime([{ name: "read_file", pluginId: "test.read" }, { name: "remote_a", pluginId: "test.remote" }]);
    const scope = new AgentScope("main:static");
    registerMainAgentTools(defineMainAgentForm([{ id: "test.read", version: 1, required: true, toolNames: ["read_file"] }]), scope, fake.runtime);
    expect(names(scope)).toEqual(["read_file"]);
    await scope.dispose();
  });
});
