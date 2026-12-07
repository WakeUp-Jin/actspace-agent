import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCordisRoot, emitNotification } from "@actspace/cordis-adapter";
import { apply, inject, ROSTER_CHANGED_EVENT } from "../plugin.js";
import { manifest } from "../manifest.js";
import type { AgentRoster } from "../service.js";

const directories: string[] = [];
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function setup(agentRuntime?: unknown) {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-plugin-")); directories.push(dataRoot);
  const root = await createCordisRoot();
  root.context.provide?.("actspace.host.session", { dataRoot });
  root.context.provide?.("session.runtime", { list: async () => [{ sessionId: "s-old", ownerAgentId: "agt_existing" }], listByAgent: async () => ({ items: [] }), getOpen: () => undefined });
  if (agentRuntime) root.context.provide?.("agent.runtime", agentRuntime);
  await root.mount("roster-test", ({ context }) => apply(context!));
  return { root, service: root.getService<AgentRoster>("space.roster")! };
}

describe("roster plugin", () => {
  it("detail.config comes from the plugin edit flow of agent.runtime, looked up per call; without it or on failure it is empty", async () => {
    const asked: string[] = [];
    let mode: "ok" | "fail" = "ok";
    const { root, service } = await setup({ pluginEdits: async () => ({ agentConfig: async (id: string) => {
      asked.push(id);
      if (mode === "fail") throw new Error("repository unreadable");
      return { bundles: ["my-read"], contextFiles: ["rules.md"] };
    } }) });
    try {
      const agent = await service.create({ name: "One" });
      expect((await service.detail(agent.id))!.config).toEqual({ bundles: ["my-read"], contextFiles: ["rules.md"] });
      expect(asked).toEqual([agent.id]);
      mode = "fail";
      expect((await service.detail(agent.id))!.config).toEqual({ bundles: [], contextFiles: [] });
    } finally { await root.dispose(); }
    const bare = await setup();
    try {
      const agent = await bare.service.create({ name: "Two" });
      expect((await bare.service.detail(agent.id))!.config).toEqual({ bundles: [], contextFiles: [] });
    } finally { await bare.root.dispose(); }
  });

  it("keeps manifest injection in step, publishes global changes and maintains the owner index", async () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    const { root, service } = await setup();
    try {
      const changes: unknown[] = [];
      root.context.on?.(ROSTER_CHANGED_EVENT, ((change: unknown) => changes.push(change)) as never);
      expect(service.ownerOf("s-old")).toBe("agt_existing");
      const agent = await service.create({ name: "One" });
      expect(changes).toMatchObject([{ type: "added", agent }]);
      emitNotification(root.context, "session/event", { type: "session/agent-set", data: { ownerAgentId: agent.id } }, { sessionId: "s-old" });
      expect(service.ownerOf("s-old")).toBe(agent.id);
      emitNotification(root.context, "session/event", { type: "session/agent-set", data: { ownerAgentId: null } }, { sessionId: "s-old" });
      expect(service.ownerOf("s-old")).toBeUndefined();
    } finally { await root.dispose(); }
  });

  it("an owner change during startup wins over the older inventory snapshot", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "roster-load-race-")); directories.push(dataRoot);
    const root = await createCordisRoot();
    let start!: () => void;
    let release!: (items: unknown[]) => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const loaded = new Promise<unknown[]>(resolve => { release = resolve; });
    root.context.provide?.("actspace.host.session", { dataRoot });
    root.context.provide?.("session.runtime", { list: () => { start(); return loaded; }, listByAgent: async () => ({ items: [] }), getOpen: () => undefined });
    const mounted = root.mount("roster-race", ({ context }) => apply(context!));
    try {
      await started;
      emitNotification(root.context, "session/event", { type: "session/agent-set", data: { ownerAgentId: "agt_new" } }, { sessionId: "s-racing" });
      release([{ sessionId: "s-racing", ownerAgentId: "agt_old" }]);
      await mounted;
      expect(root.getService<AgentRoster>("space.roster")!.ownerOf("s-racing")).toBe("agt_new");
    } finally { await root.dispose(); }
  });

  it("two installations do not share identities, owners or listeners", async () => {
    const one = await setup();
    const two = await setup();
    try {
      const agent = await one.service.create({ name: "Only one" });
      one.service.trackSession("s-new", agent.id);
      expect((await two.service.list()).map(agent => agent.id).sort()).toEqual(["agt_claude-code", "agt_codex"]);
      expect(await two.service.get(agent.id)).toBeNull();
      expect(two.service.ownerOf("s-new")).toBeUndefined();
      expect(one.service).not.toBe(two.service);
    } finally { await one.root.dispose(); await two.root.dispose(); }
  });
});
