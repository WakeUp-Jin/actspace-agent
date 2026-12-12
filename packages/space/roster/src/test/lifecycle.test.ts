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
  root.context.provide?.("session.runtime", { snapshot: () => ({ ownerAgentId: "agt_existing" }), listByAgent: async () => ({ items: [] }), getOpen: (id: string) => id === "s-old" ? {} : undefined });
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
      expect(service.ownerOf("s-old")).toBe("agt_main");
    } finally { await root.dispose(); }
  });

  it("does not enumerate sessions on startup and tracks new owners without loading cold journals", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "roster-load-")); directories.push(dataRoot);
    const root = await createCordisRoot();
    let scans = 0;
    root.context.provide?.("actspace.host.session", { dataRoot });
    root.context.provide?.("session.runtime", { list: () => { scans++; return []; }, getOpen: () => undefined });
    try {
      await root.mount("roster-test", ({ context }) => apply(context!));
      emitNotification(root.context, "session/event", { type: "session/agent-set", data: { ownerAgentId: "agt_new" } }, { sessionId: "s-racing" });
      expect(root.getService<AgentRoster>("space.roster")!.ownerOf("s-racing")).toBe("agt_new");
      expect(scans).toBe(0);
    } finally { await root.dispose(); }
  });

  it("two installations do not share identities, owners or listeners", async () => {
    const one = await setup();
    const two = await setup();
    try {
      const agent = await one.service.create({ name: "Only one" });
      one.service.trackSession("s-new", agent.id);
      expect((await two.service.list()).map(agent => agent.id).sort()).toEqual(["agt_claude-code", "agt_codex", "agt_main"]);
      expect(await two.service.get(agent.id)).toBeNull();
      expect(two.service.ownerOf("s-new")).toBeUndefined();
      expect(one.service).not.toBe(two.service);
    } finally { await one.root.dispose(); await two.root.dispose(); }
  });
});
