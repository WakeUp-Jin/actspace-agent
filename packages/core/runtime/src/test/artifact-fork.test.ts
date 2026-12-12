import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HostArtifacts, HostUploads } from "@actspace/agent-host";
import { NodeArtifactStore } from "@actspace/agent-host/node-ports";
import { createCordisRoot, provideService, requireService } from "@actspace/cordis-adapter";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { apply, SESSION_FORK_ARTIFACTS_HOST_PORT, SESSION_STORE_SERVICE } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";

it("forks snapshots and pinned uploads through the mounted Session store and rolls back only child copies", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "host-fork-"));
  const registry = createCoreCodecRegistry();
  const storage = new JsonlSessionStorage({ dataRoot, registry, runtimeId: "fork-test" });
  const root = await createCordisRoot();
  const uploads = new HostUploads(join(dataRoot, "host-uploads"));
  const files = new NodeArtifactStore(dataRoot);
  const artifacts = new HostArtifacts(uploads, files);
  try {
    root.context.provide?.("session.journal", { registry });
    root.context.provide?.("session.storage", storage);
    provideService(root.context, SESSION_FORK_ARTIFACTS_HOST_PORT, artifacts);
    await root.mount("fork-store", ({ context }) => apply(context!));
    const { store } = requireService(root.context, SESSION_STORE_SERVICE, "fork test");
    const createdWith = { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest };
    const createdAt = new Date().toISOString();
    await writeFile(join(dataRoot, "result.txt"), "result");
    const snapshot = await artifacts.reference("parent", dataRoot, "result.txt");
    const bytes = Buffer.from("original");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const upload = await uploads.begin({ deviceId: "device", sessionId: "parent", name: "附件.pdf", size: bytes.length, sha256 });
    await uploads.write("device", "parent", upload.id, 0, bytes.toString("base64"), sha256);
    await uploads.finish("device", "parent", upload.id);
    await expect(artifacts.copyForSession("parent", "child", upload.id)).rejects.toThrow();
    await uploads.pin("device", "parent", [upload.id], "submission");
    await expect(artifacts.copyForSession("other", "child", upload.id)).rejects.toThrow();

    const parent = await store.create({ sessionId: "parent", lineage: null, createdAt, createdWith });
    try {
      for (const ids of [[snapshot.id, upload.id, upload.id], [randomUUID()]]) {
        const content = ids.map(artifactId => ({ type: "artifact", artifact: { artifactId, mediaType: "application/octet-stream" } }));
        await parent.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" },
          data: { messageId: randomUUID(), content }, surface: { kind: "append" } });
      }
      await parent.flush();
    } finally { await parent.close(); }
    const fork = (newSessionId: string, boundarySeq: number) => store.fork({ parentSessionId: "parent", newSessionId, boundarySeq, createdAt, createdWith });
    const before = await readdir(files.root);
    await expect(fork("failed", 1)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(files.root)).toEqual(before);
    expect(await readdir(join(dataRoot, "sessions"))).not.toContain("failed");

    const child = await fork("child", 0);
    await child.close();
    const { content } = (await store.inspect("child")).events[0].data as { content: { artifact: { artifactId: string } }[] };
    const [result, copy, repeated] = content.map(item => item.artifact.artifactId);
    expect(result).not.toBe(snapshot.id);
    expect(copy).not.toBe(upload.id);
    expect(repeated).toBe(copy);
    expect(await readdir(files.root)).toHaveLength(before.length + 4);
    const reopened = new HostArtifacts(uploads, new NodeArtifactStore(dataRoot));
    expect(await reopened.describe("child", result)).toMatchObject({ name: "result.txt", sha256: snapshot.sha256 });
    expect(await reopened.describe("child", copy)).toMatchObject({ name: "附件.pdf", sha256 });
    expect(Buffer.from((await reopened.read("child", copy, 0, 100)).data, "base64")).toEqual(bytes);
    await expect(reopened.describe("parent", copy)).rejects.toThrow();
    await expect(reopened.describe("child", upload.id)).rejects.toThrow();
    expect(await reopened.describe("parent", upload.id)).toMatchObject({ name: "附件.pdf", sha256 });
    expect(await reopened.describe("parent", snapshot.id)).toMatchObject({ name: "result.txt" });
  } finally {
    await root.dispose();
    await storage.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
