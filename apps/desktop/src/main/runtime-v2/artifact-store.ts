import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import * as nodePath from "node:path";
import { join } from "node:path";
import { homePath, isLexicallyInside } from "@actspace/shared";
import type { ToolArtifactOwner, ToolArtifactRef } from "@actspace/tool-runtime";

type ArtifactMetadata = ToolArtifactRef & {
  readonly schemaVersion: 1;
  readonly owner: ToolArtifactOwner;
  /** The imported file's name; older artifacts have none. */
  readonly fileName?: string;
};
const MAX_FILE_NAME = 240;

export class DesktopArtifactStore {
  readonly root: string;

  constructor(dataRoot: string) {
    this.root = homePath(dataRoot, "artifacts");
  }

  async create(input: { readonly bytes: Uint8Array; readonly mediaType: string; readonly owner: ToolArtifactOwner; readonly fileName?: string }): Promise<ToolArtifactRef> {
    await mkdir(this.root, { recursive: true });
    const artifactId = randomUUID();
    const path = join(this.root, artifactId);
    const metadataPath = `${path}.json`;
    const ref = Object.freeze({
      artifactId,
      mediaType: input.mediaType,
      size: input.bytes.byteLength,
      sha256: createHash("sha256").update(input.bytes).digest("hex"),
    });
    const fileName = cleanFileName(input.fileName);
    const metadata: ArtifactMetadata = Object.freeze({ schemaVersion: 1, ...ref, owner: Object.freeze({ ...input.owner }), ...(fileName ? { fileName } : {}) });
    try {
      const file = await open(path, "wx", 0o600);
      try { await file.writeFile(input.bytes); await file.sync(); } finally { await file.close(); }
      const meta = await open(metadataPath, "wx", 0o600);
      try { await meta.writeFile(`${JSON.stringify(metadata)}\n`); await meta.sync(); } finally { await meta.close(); }
      const directory = await open(this.root, "r");
      try { await directory.sync(); } finally { await directory.close(); }
      return ref;
    } catch (error) {
      await Promise.allSettled([rm(path, { force: true }), rm(metadataPath, { force: true })]);
      throw error;
    }
  }

  async read(artifactId: string): Promise<Buffer> {
    const metadata = await this.#readVerified(artifactId);
    return metadata.bytes;
  }

  async copyForSession(parentSessionId: string, childSessionId: string, artifactId: string): Promise<ToolArtifactRef> {
    const verified = await this.#readVerified(artifactId);
    if (verified.metadata.owner.sessionId !== parentSessionId) throw new Error("Artifact does not belong to this Session.");
    return this.create({ bytes: verified.bytes, mediaType: verified.metadata.mediaType, owner: { ...verified.metadata.owner, sessionId: childSessionId }, ...(verified.metadata.fileName ? { fileName: verified.metadata.fileName } : {}) });
  }

  async readForSession(sessionId: string, artifactId: string): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string; readonly fileName?: string }> {
    const verified = await this.#readVerified(artifactId);
    if (verified.metadata.owner.sessionId !== sessionId) throw new Error("Artifact does not belong to this Session.");
    return Object.freeze({ bytes: verified.bytes, mediaType: verified.metadata.mediaType, ...(verified.metadata.fileName ? { fileName: verified.metadata.fileName } : {}) });
  }

  async resolveForSession(sessionId: string, artifactId: string): Promise<{ readonly path: string; readonly bytes: Uint8Array; readonly mediaType: string }> {
    const verified = await this.#readVerified(artifactId);
    if (verified.metadata.owner.sessionId !== sessionId) throw new Error("Artifact does not belong to this Session.");
    return Object.freeze({ path: verified.path, bytes: verified.bytes, mediaType: verified.metadata.mediaType });
  }

  async deleteForSession(sessionId: string, artifactId: string): Promise<void> {
    const verified = await this.#readVerified(artifactId);
    if (verified.metadata.owner.sessionId !== sessionId) throw new Error("Artifact does not belong to this Session.");
    await Promise.all([
      rm(verified.path),
      rm(`${verified.path}.json`),
    ]);
  }

  async #readVerified(artifactId: string): Promise<{ readonly path: string; readonly bytes: Buffer; readonly metadata: ArtifactMetadata }> {
    if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new Error("Invalid artifact id.");
    const path = join(this.root, artifactId);
    const [realRoot, realPath, realMetadataPath] = await Promise.all([realpath(this.root), realpath(path), realpath(`${path}.json`)]);
    if (!isInside(realRoot, realPath) || !isInside(realRoot, realMetadataPath)) throw new Error("Artifact escapes the store root.");
    const [rawMetadata, bytes] = await Promise.all([readFile(realMetadataPath, "utf8"), readFile(realPath)]);
    const metadata = parseMetadata(rawMetadata, artifactId);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== metadata.size || digest !== metadata.sha256) throw new Error("Artifact integrity check failed.");
    return { path: realPath, bytes, metadata };
  }
}

function isInside(root: string, target: string): boolean {
  return isLexicallyInside(nodePath, root, target, { includeRoot: true });
}

function parseMetadata(raw: string, artifactId: string): ArtifactMetadata {
  const value: unknown = JSON.parse(raw);
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Artifact metadata is invalid.");
  const record = value as Record<string, unknown>;
  const owner = record.owner;
  if (record.schemaVersion !== 1 || record.artifactId !== artifactId || typeof record.mediaType !== "string" || typeof record.size !== "number" || !Number.isSafeInteger(record.size) || record.size < 0 || typeof record.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.sha256) || owner === null || typeof owner !== "object" || Array.isArray(owner)) throw new Error("Artifact metadata is invalid.");
  const fields = owner as Record<string, unknown>;
  if ([fields.sessionId, fields.callId, fields.pluginId, fields.name].some((field) => typeof field !== "string" || field.length === 0)) throw new Error("Artifact owner metadata is invalid.");
  // An unusable name is dropped rather than failing the read: the name is only for display.
  const { fileName, ...rest } = record;
  return (typeof fileName === "string" && fileName.length > 0 ? { ...rest, fileName } : rest) as ArtifactMetadata;
}

/** Control characters removed, at most 240 characters; empty means no name. */
function cleanFileName(value: string | undefined): string | undefined {
  // eslint-disable-next-line no-control-regex
  const clean = Array.from((value ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "")).slice(0, MAX_FILE_NAME).join("");
  return clean.length > 0 ? clean : undefined;
}
