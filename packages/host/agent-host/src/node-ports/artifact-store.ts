import { syncDirectory } from "../storage.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as nodePath from "node:path";
import { join } from "node:path";
import { homePath, isLexicallyInside } from "@actspace/shared";
import { HostError } from "@actspace/shared/host-protocol";
import type { ToolImageRecord } from "@actspace/session-journal";
import type { ToolArtifactOwner, ToolArtifactRef } from "@actspace/tool-runtime";
import { VerifiedContent } from "../verified-content.js";

type ArtifactMetadata = ToolArtifactRef & { readonly schemaVersion: 1; readonly owner: ToolArtifactOwner };

type ImageOwner = Pick<ToolImageRecord, "sessionId" | "name" | "pluginId" | "callId" | "artifact">;
function privateToolImage(owner: ToolArtifactOwner) {
  return owner.pluginId === "actspace.computer-use" || owner.name === "computer_use";
}

function checkImageOwner(metadata: ArtifactMetadata, record?: ImageOwner) {
  const { owner } = metadata;
  if (!record && !privateToolImage(owner)) return;
  if (!record || owner.pluginId !== record.pluginId || owner.name !== record.name || owner.sessionId !== record.sessionId ||
      owner.callId !== record.callId || metadata.artifactId !== record.artifact.artifactId || metadata.size !== record.artifact.size ||
      metadata.mediaType !== record.artifact.mediaType || metadata.sha256 !== record.artifact.sha256) throw new Error("Image unavailable");
}

export class NodeArtifactStore {
  readonly root: string;
  readonly #ephemeral: boolean;
  readonly #verified = new VerifiedContent();
  constructor(dataRoot: string, options: { readonly ephemeral?: boolean; readonly root?: string } = {}) { this.root = options.root ?? homePath(dataRoot, "artifacts"); this.#ephemeral = options.ephemeral === true; }
  static async ephemeral(): Promise<NodeArtifactStore> { return new NodeArtifactStore("", { ephemeral: true, root: await mkdtemp(join(tmpdir(), "actspace-cli-artifacts-")) }); }
  async create(input: { readonly bytes: Uint8Array; readonly mediaType: string; readonly owner: ToolArtifactOwner }): Promise<ToolArtifactRef> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const artifactId = randomUUID(); const path = join(this.root, artifactId); const metadataPath = `${path}.json`;
    const ref = Object.freeze({ artifactId, mediaType: input.mediaType, size: input.bytes.byteLength, sha256: createHash("sha256").update(input.bytes).digest("hex") });
    const metadata: ArtifactMetadata = Object.freeze({ schemaVersion: 1, ...ref, owner: Object.freeze({ ...input.owner }) });
    try {
      const file = await open(path, "wx", 0o600);
      try { await file.writeFile(input.bytes); await file.sync(); } finally { await file.close(); }
      const meta = await open(metadataPath, "wx", 0o600);
      try { await meta.writeFile(`${JSON.stringify(metadata)}\n`); await meta.sync(); } finally { await meta.close(); }
      await syncDirectory(this.root);
      return ref;
    } catch (error) {
      await Promise.allSettled([rm(path, { force: true }), rm(metadataPath, { force: true })]);
      throw error;
    }
  }
  async read(artifactId: string): Promise<Buffer> { return (await this.#readVerified(artifactId)).bytes; }
  async verifyImage(sessionId: string, artifactId: string, record: ImageOwner) {
    const { metadata } = await this.#readRange(sessionId, artifactId, 0, 0);
    checkImageOwner(metadata, record);
    return metadata.mediaType;
  }
  async readForSession(sessionId: string, artifactId: string, expected?: ImageOwner) {
    const { bytes, metadata } = await this.#readVerified(artifactId, sessionId);
    checkImageOwner(metadata, expected);
    return Object.freeze({ bytes, mediaType: metadata.mediaType, fileName: metadata.owner.name });
  }
  async copyForSession(parentSessionId: string, childSessionId: string, artifactId: string) {
    const { bytes, metadata } = await this.#readVerified(artifactId, parentSessionId);
    checkImageOwner(metadata);
    return this.create({ bytes, mediaType: metadata.mediaType, owner: { ...metadata.owner, sessionId: childSessionId } });
  }
  /** Roll back a failed fork by removing only the named child's entry, never a resolved link target. */
  async deleteForSession(sessionId: string, artifactId: string): Promise<void> {
    await this.#entry(artifactId, sessionId);
    const path = join(this.root, artifactId);
    await rm(path);
    await rm(path + ".json");
  }
  async describeForSession(sessionId: string, artifactId: string, localPreview = false) {
    const { mediaType, size, sha256, owner } = (await this.#readRange(sessionId, artifactId, 0, 0)).metadata;
    if (privateToolImage(owner) && !localPreview) throw new Error("Image unavailable");
    return { id: artifactId, mediaType, size, sha256, name: owner.name };
  }
  /** The part of [offset, offset + length) that exists, read without loading the rest of the artifact. */
  async readRangeForSession(sessionId: string, artifactId: string, offset: number, length: number, localPreview = false) {
    const { bytes, metadata } = await this.#readRange(sessionId, artifactId, offset, length);
    if (privateToolImage(metadata.owner) && !localPreview) throw new HostError("FORBIDDEN", "Image unavailable");
    return { bytes, size: metadata.size, owner: metadata.owner, mediaType: metadata.mediaType };
  }
  async #readRange(sessionId: string, artifactId: string, offset: number, length: number): Promise<{ readonly bytes: Buffer; readonly metadata: ArtifactMetadata }> {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) throw new RangeError("Invalid artifact range.");
    const { file: path, metadata } = await this.#entry(artifactId, sessionId);
    const file = await open(path, "r");
    try {
      // The whole file is hashed only for a version of it that has not been checked before.
      if (!await this.#verified.matches(artifactId, file, metadata)) throw new Error("Artifact integrity check failed.");
      const bytes = Buffer.alloc(Math.max(0, Math.min(length, metadata.size - offset)));
      if ((await file.read(bytes, 0, bytes.length, offset)).bytesRead !== bytes.length) throw new Error("Artifact integrity check failed.");
      return { bytes, metadata };
    } finally { await file.close(); }
  }
  async #locate(artifactId: string): Promise<{ readonly file: string; readonly metadataFile: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new Error("Invalid artifact id.");
    const path = join(this.root, artifactId);
    const [root, file, metadataFile] = await Promise.all([realpath(this.root), realpath(path), realpath(`${path}.json`)]);
    for (const target of [file, metadataFile]) if (!isLexicallyInside(nodePath, root, target, { includeRoot: true })) throw new Error("Artifact escapes the store root.");
    return { file, metadataFile };
  }
  async resolveForSession(sessionId: string, artifactId: string, expectedImage?: ToolImageRecord): Promise<{ readonly path: string; readonly mediaType: string }> {
    if (expectedImage) {
      if (privateToolImage(expectedImage)) throw new Error("Image unavailable");
      return { path: "", mediaType: await this.verifyImage(sessionId, artifactId, expectedImage) };
    }
    const stored = await this.readForSession(sessionId, artifactId);
    return { path: await realpath(join(this.root, artifactId)), mediaType: stored.mediaType };
  }
  async exportForSession(sessionId: string, artifacts: readonly { readonly artifactId: string; readonly mediaType: string }[], outDir: string): Promise<void> {
    const unique = [...new Map(artifacts.map((artifact) => [artifact.artifactId, artifact])).values()];
    if (unique.length === 0) return;
    const target = join(outDir, "artifacts"); await mkdir(target, { recursive: true }); const manifest = [];
    for (const artifact of unique) {
      const stored = await this.readForSession(sessionId, artifact.artifactId);
      if (stored.mediaType !== artifact.mediaType) throw new Error("Artifact media type does not match the Session projection.");
      const filename = `${artifact.artifactId}${extensionFor(stored.mediaType)}`;
      await writeFile(join(target, filename), stored.bytes, { flag: "wx" });
      manifest.push({ artifactId: artifact.artifactId, mediaType: stored.mediaType, filename });
    }
    await writeFile(join(target, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  }
  async dispose(): Promise<void> { if (this.#ephemeral) await rm(this.root, { recursive: true, force: true }); }
  async #entry(artifactId: string, sessionId?: string) {
    const { file, metadataFile } = await this.#locate(artifactId);
    const metadata = parseMetadata(await readFile(metadataFile, "utf8"), artifactId);
    if (sessionId !== undefined && metadata.owner.sessionId !== sessionId) throw new Error("Artifact does not belong to this Session.");
    return { file, metadata };
  }
  async #readVerified(artifactId: string, sessionId?: string) {
    const { file, metadata } = await this.#entry(artifactId, sessionId);
    const bytes = await readFile(file);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== metadata.size || digest !== metadata.sha256) throw new Error("Artifact integrity check failed.");
    return { bytes, metadata };
  }
}

function extensionFor(mediaType: string): string { return mediaType === "image/png" ? ".png" : mediaType === "image/jpeg" ? ".jpg" : mediaType === "image/gif" ? ".gif" : mediaType === "image/webp" ? ".webp" : ".bin"; }

function parseMetadata(raw: string, artifactId: string): ArtifactMetadata {
  const value: unknown = JSON.parse(raw); if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Artifact metadata is invalid.");
  const record = value as Record<string, unknown>; const owner = record.owner;
  if (record.schemaVersion !== 1 || record.artifactId !== artifactId || typeof record.mediaType !== "string" || typeof record.size !== "number" || !Number.isSafeInteger(record.size) || record.size < 0 || typeof record.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.sha256) || owner === null || typeof owner !== "object" || Array.isArray(owner)) throw new Error("Artifact metadata is invalid.");
  const fields = owner as Record<string, unknown>; if ([fields.sessionId, fields.callId, fields.pluginId, fields.name].some((field) => typeof field !== "string" || field.length === 0)) throw new Error("Artifact owner metadata is invalid.");
  return value as ArtifactMetadata;
}
