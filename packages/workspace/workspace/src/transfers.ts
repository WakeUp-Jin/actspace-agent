import { randomUUID, createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { HOST_LIMITS, HostError, HostRequestError, type HostParams } from "@actspace/shared/host-protocol";
import type { Caller } from "@actspace/host-methods";
import { checkedFile, writeWorkspaceMarkdownFile } from "./workspace-fs-service.js";
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
type Write = {
  owner: string;
  target: string;
  size: number;
  sha256: string;
  parts: Buffer[];
  offset: number;
  timer: ReturnType<typeof setTimeout>;
};
export class Transfers {
  readonly #writes = new Map<string, Write>();
  readonly #connections = new Set<string>();
  #drop(id: string) {
    clearTimeout(this.#writes.get(id)?.timer);
    this.#writes.delete(id);
  }
  dispose() {
    for (const id of this.#writes.keys()) this.#drop(id);
    this.#connections.clear();
  }
  #get(id: string, c: Caller) {
    const item = this.#writes.get(id);
    if (!item || item.owner !== c.connectionId) throw new HostError("NOT_FOUND", "Unknown Markdown write");
    return item;
  }
  async begin(p: HostParams<"workspaces.beginMarkdownWrite">, c: Caller) {
    if (p.size > HOST_LIMITS.fileBytes || !/^[a-f0-9]{64}$/.test(p.sha256))
      throw new HostRequestError("Invalid Markdown file");
    const owner = c.connectionId;
    if (!this.#connections.has(owner)) {
      this.#connections.add(owner);
      c.onClose(() => {
        this.#connections.delete(owner);
        for (const [id, item] of this.#writes) if (item.owner === owner) this.#drop(id);
      });
    }
    const target = await checkedFile(p.workspaceRoot, p.relativePath, true);
    if (!this.#connections.has(owner)) throw new HostError("REVOKED", "Connection closed");
    if (this.#writes.size >= 16 || [...this.#writes.values()].filter((item) => item.owner === owner).length >= 2)
      throw new HostError("LIMIT_EXCEEDED", "Too many Markdown writes");
    const writeId = randomUUID();
    this.#writes.set(writeId, {
      owner,
      target,
      size: p.size,
      sha256: p.sha256,
      parts: [],
      offset: 0,
      timer: setTimeout(() => this.#drop(writeId), 120000).unref(),
    });
    return { writeId, offset: 0 };
  }
  chunk(p: HostParams<"workspaces.writeMarkdownChunk">, c: Caller) {
    const w = this.#get(p.writeId, c);
    if (p.offset !== w.offset) throw new HostError("CONFLICT", "Wrong write offset");
    const data = Buffer.from(p.data, "base64");
    if (
      !data.length ||
      data.length > HOST_LIMITS.chunkBytes ||
      w.offset + data.length > w.size ||
      data.toString("base64") !== p.data ||
      digest(data) !== p.sha256 ||
      w.parts.length >= 4096
    )
      throw new HostRequestError("Invalid Markdown chunk");
    w.parts.push(data);
    w.offset += data.length;
    return { writeId: p.writeId, offset: w.offset };
  }
  abort(id: string, c: Caller) {
    this.#get(id, c);
    this.#drop(id);
    return null;
  }
  async save(p: HostParams<"workspaces.writeMarkdownFile">, c: Caller) {
    if ((p.content === undefined) === (p.writeId === undefined))
      throw new HostRequestError("Expected one Markdown source");
    const { workspaceRoot, relativePath } = p;
    if (p.content !== undefined) return writeWorkspaceMarkdownFile({ workspaceRoot, relativePath, content: p.content });
    const w = this.#get(p.writeId, c);
    if (w.offset !== w.size || w.target !== (await checkedFile(workspaceRoot, relativePath, true)))
      throw new HostError("CONFLICT", "Incomplete write or different target");
    this.abort(p.writeId, c);
    const data = Buffer.concat(w.parts);
    if (digest(data) !== w.sha256) throw new HostRequestError("Markdown digest mismatch");
    return writeWorkspaceMarkdownFile({
      workspaceRoot,
      relativePath,
      content: new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(data),
    });
  }
}
export async function readTextChunk(root: string, p: HostParams<"workspaces.readTextChunk">) {
  if (!p.length || p.length > HOST_LIMITS.chunkBytes) throw new HostRequestError("Invalid read range");
  const path = await checkedFile(root, p.relativePath);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size } = await file.stat();
    if (size > HOST_LIMITS.copyTextBytes || p.offset > size) throw new HostError("LIMIT_EXCEEDED", "Invalid text size");
    const text = Buffer.alloc(size);
    const { bytesRead } = await file.read(text, 0, size, 0);
    if (bytesRead !== size || text.includes(0)) throw new HostRequestError("Expected plain text");
    try {
      new TextDecoder("utf8", { fatal: true }).decode(text);
    } catch {
      throw new HostRequestError("Expected UTF-8 text");
    }
    const data = text.subarray(p.offset, p.offset + p.length);
    return { size, data: data.toString("base64"), sha256: digest(data) };
  } finally {
    await file.close();
  }
}
