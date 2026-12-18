import { createHash } from "node:crypto";
import type { WorkspaceWriteMarkdownFileInput } from "@actspace/shared";
import { HOST_LIMITS, type HostChunk, type SpeechClip, type SpeechPlaybackResult } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "./service";
import type { DesktopSpeechPlayback } from "./speech-playback";

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export async function readChunks(size: number, limit: number, read: (offset: number, length: number) => Promise<HostChunk>, hash?: string) {
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) throw new Error("文件大小超限");
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const length = Math.min(size - offset, HOST_LIMITS.chunkBytes);
    const chunk = await read(offset, length);
    const part = Buffer.from(chunk.data, "base64");
    if (chunk.size !== size || !part.length || part.length > length || digest(part) !== chunk.sha256) throw new Error("分块校验失败");
    offset += part.copy(bytes, offset);
  }
  if (hash !== undefined && digest(bytes) !== hash) throw new Error("文件校验失败");
  return bytes;
}

export async function saveMarkdown(rpc: DesktopRpc, input: WorkspaceWriteMarkdownFileInput) {
  const method = "workspaces.writeMarkdownFile";
  if (Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: Number.MAX_SAFE_INTEGER, method, params: input })) <= HOST_LIMITS.frameBytes)
    return rpc.request(method, input);
  const { content, ...target } = input;
  const bytes = Buffer.from(content);
  const start = await rpc.request("workspaces.beginMarkdownWrite", { ...target, size: bytes.length, sha256: digest(bytes) });
  const { writeId } = start;
  try {
    if (start.offset !== 0) throw new Error("写入起点错误");
    for (let offset = 0; offset < bytes.length;) {
      const part = bytes.subarray(offset, offset + HOST_LIMITS.chunkBytes);
      const ack = await rpc.request("workspaces.writeMarkdownChunk", { writeId, offset, data: part.toString("base64"), sha256: digest(part) });
      if (ack.writeId !== writeId || ack.offset !== offset + part.length) throw new Error("写入进度错误");
      offset = ack.offset;
    }
    return await rpc.request(method, { ...target, writeId });
  } catch (error) {
    await rpc.request("workspaces.abortMarkdownWrite", { writeId }).catch(() => {});
    throw error;
  }
}

export class SpeechReceiver {
  private active?: AbortController;
  constructor(private readonly rpc: DesktopRpc, private readonly player: Pick<DesktopSpeechPlayback, "play" | "stop">) {}
  async cancel() {
    const controller = this.active;
    if (!controller) return;
    // The Host has released the clip (or the connection has gone away).
    // Detach before aborting so a late read or player exit cannot acknowledge it.
    this.active = undefined;
    controller.abort();
    await this.player.stop();
  }
  async receive(clip: SpeechClip) {
    this.active?.abort();
    const controller = this.active = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), Math.min(300_000, Math.max(0, clip.expiresAt - Date.now())));
    let outcome: SpeechPlaybackResult["outcome"] = "failed";
    try {
      const audio = await readChunks(clip.size, HOST_LIMITS.fileBytes, (offset, length) => {
        signal.throwIfAborted();
        return this.rpc.request("englishLearning.readSpeech", { clipId: clip.clipId, offset, length });
      }, clip.sha256);
      signal.throwIfAborted();
      await this.player.play(audio, signal);
      outcome = "played";
    } catch (error) {
      if (this.active === controller) throw error;
    } finally {
      clearTimeout(timer);
      if (this.active === controller) {
        this.active = undefined;
        await this.rpc.request("englishLearning.finishSpeech", { clipId: clip.clipId, outcome: signal.aborted ? "stopped" : outcome });
      }
    }
  }
}
