import { coreEvent, surfaceNode } from "@actspace/shared/runtime-v2";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore } from "../session-store.js";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "fork-artifacts-")); roots.push(dataRoot);
  const registry = createCoreCodecRegistry();
  const copies = new Map<string, string>();
  const artifacts = {
    copyForSession: vi.fn(async (parent: string, child: string, id: string) => {
      if (id === "missing") throw new Error("missing artifact");
      const next = `${child}-${id}`; copies.set(next, child); return { artifactId: next };
    }),
    deleteForSession: vi.fn(async (_session: string, id: string) => { copies.delete(id); }),
  };
  const options = { dataRoot, registry, runtimeId: "test", forkArtifacts: artifacts };
  const persistence = new JsonlSessionStorage(options);
  const store = new SessionStore(options, persistence);
  const createdWith = { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest };
  const parent = await store.create({ sessionId: "parent", lineage: null, createdAt: new Date().toISOString(), createdWith });
  async function message(id: string) {
    const content = [{ type: "image", artifactId: id, mimeType: "image/png" }, { type: "artifact", artifact: { artifactId: id, mediaType: "image/png" } }, { type: "text", text: `keep ${id}` }];
    await parent.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: id, content }, surface: { kind: "append" } });
    await parent.flush();
  }
  async function fork(parentSessionId = "parent", newSessionId = "child", boundarySeq = 0, origin: "fork" | "side-chat" | "delegation" = "fork") {
    return store.fork({ parentSessionId, newSessionId, boundarySeq, origin, createdAt: new Date().toISOString(), createdWith });
  }
  return { dataRoot, store, persistence, parent, message, fork, artifacts, copies };
}

it("copies referenced artifacts once, rewrites data and surface, preserves parent and supports another fork", async () => {
  const f = await fixture();
  await f.message("image"); await f.message("later"); await f.parent.close();
  const child = await f.fork();
  expect(f.artifacts.copyForSession.mock.calls).toEqual([["parent", "child", "image"]]);
  const event = child.journal.events[0];
  expect(event.data).toMatchObject({ content: [{ artifactId: "child-image" }, { artifact: { artifactId: "child-image" } }, { text: "keep image" }] });
  // surface 只是标记，节点从改写后的 data 推出（agent-spec-surface-derived.md §4.2）。
  expect(event.surface).toEqual({ kind: "append" });
  expect(surfaceNode(event)?.content).toEqual((event.data as { content: unknown }).content);
  expect(JSON.stringify((await f.store.inspect("parent")).events)).not.toContain("child-image");
  await child.close();
  const grandchild = await f.fork("child", "grandchild");
  expect(f.artifacts.copyForSession).toHaveBeenLastCalledWith("child", "grandchild", "child-image");
  await grandchild.close();
  const reopened = await f.store.open("child");
  expect(reopened.journal.events[0]).toEqual(event); await reopened.close();
});

it.each(["fork", "side-chat", "delegation"] as const)("keeps session-scoped pixels with the parent across a disk reopen and %s, preserving ordinary images", async origin => {
  const f = await fixture();
  const ids = { turnId: "t", stepId: "step", agentRunId: "run", requestId: "req" };
  const tool = { callId: "call", name: "computer_use", pluginId: "actspace.computer-use" };
  const artifact = { artifactId: "screenshot-id", mediaType: "image/png", size: 1024, sha256: "a".repeat(64) };
  const ordinary = { ...artifact, artifactId: "ordinary" };
  const imageHistory = {
    sessionId: "parent", pluginId: tool.pluginId, name: tool.name, frameId: "F1", kind: "capture", limit: 3,
    capturedAt: "2026-12-20T00:01:02.000Z", width: 40, height: 20, action: "screenshot", delivery: "not_sent",
  };
  const entries = await f.parent.appendMany([
    coreEvent("turn/start", { turnId: "t", agentRunId: "run", mode: "agent", modeRevision: 0 }),
    coreEvent("step/start", { ...ids, stepIndex: 1 }),
    coreEvent("tool/call", { ...ids, ...tool, args: { action: "screenshot" } }),
    coreEvent("tool/result", {
      ...tool, status: "completed", summary: "Observed F1", failure: null, detail: [],
      modelOutput: [{ type: "text", text: "Observed F1" }, { type: "artifact", artifact, imageHistory }, { type: "artifact", artifact: ordinary }],
      artifacts: [artifact, ordinary], renderer: { id: "preview", schemaVersion: 1, props: { artifactId: artifact.artifactId } },
    }, { surface: { kind: "append" } }),
    coreEvent("step/end", { turnId: "t", stepId: "step", reason: "tool-use" }),
    coreEvent("turn/end", { turnId: "t", reason: "completed" }),
    coreEvent("user/message", { messageId: "again", agentRunId: "run", content: [
      { type: "text", text: "This message stays" }, { type: "image", artifactId: artifact.artifactId, mimeType: artifact.mediaType },
    ] }, { surface: { kind: "append" } }),
  ]);
  await f.parent.close();
  const reopened = await f.store.open("parent");
  expect(reopened.journal.toolImages.stream("parent", tool.pluginId, tool.name)?.get("F1")?.artifact).toEqual(artifact);
  await reopened.close();
  const child = await f.fork("parent", "child", entries.at(-1)!.seq, origin);
  expect(f.artifacts.copyForSession.mock.calls).toEqual([["parent", "child", "ordinary"]]);
  expect(child.journal.events[3].data).toMatchObject({
    modelOutput: [{ type: "text", text: "Observed F1" }, { type: "artifact", artifact: { artifactId: "child-ordinary" } }],
    artifacts: [{ artifactId: "child-ordinary" }], renderer: null,
  });
  expect(JSON.stringify(child.journal.events)).not.toContain("screenshot-id");
  expect(child.journal.events.at(-1)?.data).toMatchObject({ content: [{ type: "text", text: "This message stays" }] });
  await child.close();
});

it("rolls back copied files and child directory when a later artifact cannot be copied", async () => {
  const f = await fixture();
  await f.message("image"); await f.message("missing"); await f.parent.close();
  await expect(f.fork("parent", "child", 1)).rejects.toThrow("missing artifact");
  expect(f.copies.size).toBe(0);
  expect(await readdir(join(f.dataRoot, "sessions"))).toEqual(["parent"]);
});

it("does not overwrite an existing child or copy artifacts for an invalid boundary", async () => {
  const f = await fixture(); await f.message("image"); await f.parent.close();
  await expect(f.fork("parent", "bad", 99)).rejects.toThrow();
  expect(f.artifacts.copyForSession).not.toHaveBeenCalled();
  const child = await f.fork(); await child.close();
  await expect(f.fork()).rejects.toThrow();
  expect(f.artifacts.copyForSession).toHaveBeenCalledTimes(1);
  expect((await f.store.inspect("child")).header?.sessionId).toBe("child");
});

it("rolls back artifacts when publishing the child Journal fails", async () => {
  const f = await fixture(); await f.message("image"); await f.parent.close();
  const create = f.persistence.create.bind(f.persistence);
  vi.spyOn(f.persistence, "create").mockImplementationOnce(async header => {
    const handle = await create(header);
    vi.spyOn(handle, "append").mockRejectedValueOnce(new Error("disk full"));
    return handle;
  });
  await expect(f.fork()).rejects.toThrow("disk full");
  expect(f.artifacts.deleteForSession).toHaveBeenCalledWith("child", "child-image");
  expect(f.copies.size).toBe(0);
  expect(await readdir(join(f.dataRoot, "sessions"))).toEqual(["parent"]);
});
