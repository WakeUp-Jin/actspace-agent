import { readChunks } from "../transfers";
import type { SessionArtifactReadResult } from "@actspace/shared";
import { open } from "node:fs/promises";
import { dialog, Menu, type BrowserWindow } from "electron";
import type { SessionRef } from "@actspace/shared/host-protocol";
import type { RemoteSessionRouter } from "./session-router";
export class RemoteArtifacts {
  constructor(private readonly router: RemoteSessionRouter, private readonly getWindow: () => BrowserWindow | undefined) {}
  async read(ref: SessionRef, id: string) {
    const { sessionId, hostId } = ref;
    const description = await this.router.rpc.request("artifacts.describe", { sessionId, artifactId: id }, hostId);
    const bytes = await readChunks(description.size, 25 * 1024 * 1024,
      (offset, length) => this.router.rpc.request("artifacts.read", { sessionId, artifactId: id, offset, length }, hostId), description.sha256);
    return { ...description, bytes };
  }
  async safePreview(ref: SessionRef, id: string) {
    const description = await this.router.rpc.request("artifacts.describe", { sessionId: ref.sessionId, artifactId: id }, ref.hostId);
    if (description.mediaType === "text/plain" && description.size <= 1024 * 1024) {
      const value = await this.read(ref, id);
      return { name: value.name, size: value.size, text: new TextDecoder("utf-8", { fatal: true }).decode(value.bytes) };
    }
    if (["image/png", "image/jpeg", "image/webp"].includes(description.mediaType)) {
      const value = await this.read(ref, id);
      return { name: value.name, size: value.size, dataUrl: `data:${value.mediaType};base64,${value.bytes.toString("base64")}` };
    }
    return { name: description.name, size: description.size };
  }
  async preview(ref: SessionRef, id: string): Promise<SessionArtifactReadResult> {
    const value = await this.read(ref, id);
    if (value.mediaType !== "image/png" && value.mediaType !== "image/jpeg" && value.mediaType !== "image/webp") return { name: value.name, relativePath: id, size: value.size, error: "unsupported_format" };
    return { name: value.name, relativePath: id, size: value.size, mimeType: value.mediaType, dataUrl: `data:${value.mediaType};base64,${value.bytes.toString("base64")}` };
  }
  async menu(ref: SessionRef, id: string) {
    const window = this.getWindow(); if (!window) return { shown: false };
    Menu.buildFromTemplate([{ label: "保存远端文件…", click: () => { void this.save(ref, id).catch(error => dialog.showErrorBox("下载失败", error instanceof Error ? error.message : String(error))); } }]).popup({ window });
    return { shown: true };
  }
  async save(ref: SessionRef, id: string) {
    const value = await this.read(ref, id), window = this.getWindow();
    const options = { title: "保存远端文件", defaultPath: value.name.replace(/[/\\]/g, "_") };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return;
    // Explicit path selection does not silently overwrite an existing file.
    const file = await open(result.filePath, "wx", 0o600);
    try { await file.writeFile(value.bytes); await file.sync(); } finally { await file.close(); }
  }
}
