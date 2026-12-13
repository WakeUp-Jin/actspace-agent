import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Registry } from "@actspace/host-methods";
import { expect, it, vi } from "vitest";
import { registerRoster } from "../host.js";
import { AgentRoster } from "../service.js";

it("projects live readiness, checks revisions and stops publishing after the caller closes", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-rpc-"));
  const roster = new AgentRoster({ dataRoot, models: {
    available: () => true, default: () => ({ model: "chat", thinking: null }), setDefault: vi.fn(),
  } });
  const operations = new Map<string, Parameters<Registry["add"]>[2]>();
  const publish = vi.fn();
  const revisions: string[] = [];
  const remove = registerRoster({
    add(method, _, run) { operations.set(method, run); return () => { operations.delete(method); }; },
    publish, async commitDomain(expected, write) { const result = await write(); revisions.push(expected); return result; },
  }, roster, async engine => engine === "codex");
  let close = () => {};
  const call = (name: string, input: Record<string, unknown>) => operations.get("agents." + name)!(input, {
    connectionId: "watcher", deviceId: "device", onClose(stop) { close = stop; }, afterReply: vi.fn(),
  });
  try {
    expect(operations.size).toBe(9);
    expect(await call("watch", { enabled: true })).toMatchObject({ ok: true, value: expect.arrayContaining([
      expect.objectContaining({ id: "agt_main", runnable: true, model: { model: "chat", thinking: null } }),
      expect.objectContaining({ engine: "codex", runnable: true }), expect.objectContaining({ engine: "claude-code", runnable: false }),
    ]) });
    await expect(call("create", { name: "Private", origin: "builtin" })).rejects.toThrow();
    expect(await call("create", { name: "Sam" })).toMatchObject({ ok: true, value: { name: "Sam", runnable: true } });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(publish.mock.calls[0]).toMatchObject([{ kind: "agentsChanged", payload: { change: { type: "added", agent: { name: "Sam" } } } }, "watcher"]);
    close();
    const update = { agentId: "agt_codex", patch: { engineModel: { model: "fixture" } } };
    await expect(call("update", update)).rejects.toThrow();
    expect(await call("update", { ...update, expectedRevision: "r1" })).toMatchObject({ ok: true, value: { runnable: true } });
    expect(revisions).toEqual(["r1"]);
    expect(await call("update", { ...update, agentId: "missing", expectedRevision: "r2" })).toMatchObject({ ok: false });
    expect(revisions).toEqual(["r1"]);
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    remove();
    await roster.dispose();
    await rm(dataRoot, { recursive: true, force: true });
  }
  expect(operations.size).toBe(0);
});
