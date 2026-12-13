import { createHash, randomUUID } from "node:crypto";
import { choice, install, type Caller, type Registry } from "@actspace/host-methods";
import { HOST_LIMITS, HostError, HostRequestError, type HostParams } from "@actspace/shared/host-protocol";
import { SpeechError, type SpeechHostPort } from "./host-port.js";
import type { EnglishLearningService } from "./service.js";

export type SpeechSettingsPort = Pick<SpeechHostPort, "settings" | "resolveCredential" | "subscribeSettings">;
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const lifetime = 5 * 60_000;
type Clip = { clipId: string; data: Buffer; finish(error?: Error): void };

/** The queue advances only after the client acknowledges playback. */
export class SpeechDelivery implements SpeechHostPort {
  readonly supported = true;
  #clip?: Clip;
  #owner?: string;
  readonly #connected = new Set<string>();
  constructor(
    private readonly registry: Registry,
    private readonly config: SpeechSettingsPort,
  ) {}
  settings() {
    return this.config.settings();
  }
  resolveCredential() {
    return this.config.resolveCredential();
  }
  subscribeSettings(f: () => void) {
    return this.config.subscribeSettings(f);
  }
  claim(c: Caller, onClose: () => void) {
    const id = c.connectionId;
    if (this.#owner && this.#owner !== id) throw new HostError("CONFLICT", "另一台设备正在使用朗读");
    this.#owner = id;
    if (this.#connected.has(id)) return;
    this.#connected.add(id);
    c.onClose(() => {
      this.#connected.delete(id);
      if (this.#owner !== id) return;
      this.release();
      onClose();
    });
  }
  release() {
    this.#owner = undefined;
    this.#clip?.finish();
  }
  async play(audio: Uint8Array, signal: AbortSignal) {
    signal.throwIfAborted();
    const owner = this.#owner;
    if (!owner || this.#clip || !audio.byteLength || audio.byteLength > HOST_LIMITS.fileBytes)
      throw new SpeechError("playback", "无法播放语音。");
    const data = Buffer.from(audio),
      clipId = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        if (this.#clip?.clipId !== clipId) return;
        this.#clip = undefined;
        signal.removeEventListener("abort", abort);
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const abort = () => finish(signal.reason);
      const timer = setTimeout(() => finish(new SpeechError("playback", "等待播放超时。")), lifetime).unref();
      this.#clip = { data, clipId, finish };
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.registry.publish(
          {
            kind: "speechReady",
            payload: {
              clipId,
              mediaType: "audio/mpeg",
              size: data.length,
              sha256: digest(data),
              expiresAt: Date.now() + lifetime,
            },
          },
          owner,
        );
      } catch {
        finish(new SpeechError("playback", "无法发送语音。"));
      }
    });
  }
  async stop() {
    this.#clip?.finish();
  }
  #get(id: string, c: Caller) {
    if (this.#owner !== c.connectionId || !this.#clip || this.#clip.clipId !== id)
      throw new HostError("NOT_FOUND", "Unknown speech clip");
    return this.#clip;
  }
  read(p: HostParams<"englishLearning.readSpeech">, c: Caller) {
    const { data } = this.#get(p.clipId, c);
    if (!p.length || p.length > HOST_LIMITS.chunkBytes || p.offset >= data.length)
      throw new HostRequestError("Invalid speech range");
    const bytes = data.subarray(p.offset, p.offset + p.length);
    return { size: data.length, sha256: digest(bytes), data: bytes.toString("base64") };
  }
  finish(p: HostParams<"englishLearning.finishSpeech">, c: Caller) {
    this.#get(p.clipId, c).finish(p.outcome === "failed" ? new SpeechError("playback", "语音播放失败。") : undefined);
  }
}
export function registerSpeechMethods(registry: Registry, service: EnglishLearningService, port: SpeechDelivery) {
  const claim = (c: Caller) =>
    port.claim(c, () => {
      void service.disable();
    });
  const remove = install(registry, (on) => {
    on("englishLearning.getState", {}, () => service.getState());
    on("englishLearning.setTarget", { enabled: "b", sessionId: "nullable" }, async (p, c) => {
      if (p.enabled && !p.sessionId) throw new HostRequestError("Session required");
      claim(c);
      try {
        if (p.enabled && p.sessionId) return await service.enableSession(p.sessionId);
        const state = await service.disable();
        port.release();
        return state;
      } catch (error) {
        if (!service.getState().enabled) port.release();
        throw error;
      }
    });
    on("englishLearning.previewSpeech", {}, (_, c) => {
      claim(c);
      return service.preview();
    });
    on("englishLearning.stopSpeech", {}, async (_, c) => {
      claim(c);
      const state = await service.stop();
      if (!state.enabled) port.release();
      return state;
    });
    on("englishLearning.readSpeech", { clipId: "s", offset: "n", length: "n" }, (p, c) => port.read(p, c));
    on(
      "englishLearning.finishSpeech",
      { clipId: "s", outcome: choice("played", "stopped", "failed") },
      async (p, c) => {
        port.finish(p, c);
        if (p.outcome === "stopped") await service.stop();
        return service.getState();
      },
    );
  });
  const off = service.subscribe((payload) => {
    if (!payload.enabled && !payload.queuedSegments && !["playing", "synthesizing"].includes(payload.speechStatus))
      port.release();
    registry.publish({ kind: "englishLearningStateChanged", payload });
  });
  return () => {
    off();
    remove();
    port.release();
  };
}
