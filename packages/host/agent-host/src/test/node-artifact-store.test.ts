import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NodeArtifactStore } from "../node-ports/artifact-store.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("NodeArtifactStore", () => {
  it("persists owner metadata, enforces Session ownership and detects metadata tampering", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-cli-artifact-")); roots.push(root);
    const store = new NodeArtifactStore(root);
    const ref = await store.create({ bytes: Buffer.from("original"), mediaType: "text/plain", owner: { sessionId: "session-a", callId: "call", pluginId: "plugin", name: "tool" } });
    await expect(store.readForSession("session-a", ref.artifactId)).resolves.toMatchObject({ mediaType: "text/plain" });
    await expect(store.readForSession("session-b", ref.artifactId)).rejects.toThrow("does not belong");
    await expect(store.resolveForSession("session-a", ref.artifactId)).resolves.toEqual({ path: await realpath(join(store.root, ref.artifactId)), mediaType: "text/plain" });
    await expect(store.resolveForSession("session-b", ref.artifactId)).rejects.toThrow("does not belong");
    const metadataPath = join(store.root, `${ref.artifactId}.json`);
    const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as Record<string, unknown>;
    await writeFile(metadataPath, `${JSON.stringify({ ...metadata, sha256: "0".repeat(64) })}\n`);
    await expect(store.read(ref.artifactId)).rejects.toThrow("integrity check failed");
  });

  it("reads a range for the owning Session only and refuses content that no longer matches its digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-cli-artifact-range-")); roots.push(root);
    const store = new NodeArtifactStore(root);
    const ref = await store.create({ bytes: Buffer.from("0123456789"), mediaType: "text/plain", owner: { sessionId: "session-a", callId: "call", pluginId: "plugin", name: "digits.txt" } });
    const range = async (offset: number, length: number) => { const part = await store.readRangeForSession("session-a", ref.artifactId, offset, length); return [part.bytes.toString(), part.size]; };
    expect(await range(0, 4)).toEqual(["0123", 10]);
    expect(await range(8, 4)).toEqual(["89", 10]);
    expect(await range(10, 4)).toEqual(["", 10]);
    expect(await range(25, 4)).toEqual(["", 10]);
    expect(await range(3, 0)).toEqual(["", 10]);
    await expect(store.readRangeForSession("session-a", ref.artifactId, -1, 4)).rejects.toThrow(RangeError);
    await expect(store.readRangeForSession("session-a", ref.artifactId, 0.5, 4)).rejects.toThrow(RangeError);
    await expect(store.readRangeForSession("session-b", ref.artifactId, 0, 4)).rejects.toThrow("does not belong");
    await expect(store.describeForSession("session-a", ref.artifactId)).resolves.toEqual({ id: ref.artifactId, mediaType: "text/plain", size: 10, sha256: ref.sha256, name: "digits.txt" });
    await expect(store.describeForSession("session-b", ref.artifactId)).rejects.toThrow("does not belong");

    await writeFile(join(store.root, ref.artifactId), "0123456780");
    await expect(store.readRangeForSession("session-a", ref.artifactId, 0, 4)).rejects.toThrow("integrity check failed");
    await expect(store.describeForSession("session-a", ref.artifactId)).rejects.toThrow("integrity check failed");
    await writeFile(join(store.root, ref.artifactId), "01234");
    await expect(store.readRangeForSession("session-a", ref.artifactId, 0, 4)).rejects.toThrow("integrity check failed");
  });

  it("forks independent owned files, preserves names and checks ownership before copy or cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "artifact-fork-")); roots.push(root);
    const store = new NodeArtifactStore(root);
    const owner = { sessionId: "parent", callId: "call", pluginId: "source", name: "报告.txt" };
    const ref = await store.create({ bytes: Buffer.from("text"), mediaType: "text/plain", owner });
    await expect(store.copyForSession("other", "child", ref.artifactId)).rejects.toThrow("does not belong");
    const copy = await store.copyForSession("parent", "child", ref.artifactId);
    expect(copy.artifactId).not.toBe(ref.artifactId);
    const path = join(store.root, copy.artifactId);
    expect(JSON.parse(await readFile(path + ".json", "utf8"))).toMatchObject({ owner: { ...owner, sessionId: "child" }, sha256: ref.sha256 });
    await expect(store.deleteForSession("parent", copy.artifactId)).rejects.toThrow("does not belong");
    expect(await store.readForSession("child", copy.artifactId)).toMatchObject({ fileName: owner.name, bytes: Buffer.from("text") });
    await writeFile(join(store.root, ref.artifactId), "oops");
    await expect(store.copyForSession("parent", "child", ref.artifactId)).rejects.toThrow("integrity");
    const next = await store.copyForSession("child", "grandchild", copy.artifactId);
    await store.deleteForSession("child", copy.artifactId);
    for (const file of [path, path + ".json"]) await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await store.describeForSession("grandchild", next.artifactId)).toMatchObject({ name: owner.name, sha256: ref.sha256 });
    expect(await readFile(join(store.root, ref.artifactId), "utf8")).toBe("oops");
  });

  it("exports referenced ephemeral artifacts and removes the temporary store", async () => {
    const out = await mkdtemp(join(tmpdir(), "actspace-cli-artifact-out-")); roots.push(out);
    const store = await NodeArtifactStore.ephemeral(); const storeRoot = store.root;
    const ref = await store.create({ bytes: Buffer.from([137, 80, 78, 71]), mediaType: "image/png", owner: { sessionId: "session-a", callId: "call", pluginId: "plugin", name: "tool" } });

    await store.exportForSession("session-a", [ref], out);

    const manifest = JSON.parse(await readFile(join(out, "artifacts", "manifest.json"), "utf8")) as readonly { filename: string }[];
    expect(manifest).toEqual([{ artifactId: ref.artifactId, mediaType: "image/png", filename: `${ref.artifactId}.png` }]);
    expect(await readFile(join(out, "artifacts", manifest[0].filename))).toEqual(Buffer.from([137, 80, 78, 71]));
    await store.dispose();
    await expect(access(storeRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
