import type { HostSessionParams } from "./session";

export type HostUploadParams = HostSessionParams & { readonly uploadId: string };
export type HostFileInfo = { readonly name: string; readonly size: number; readonly sha256: string };
export type HostUpload = HostFileInfo & { readonly id: string; readonly offset: number; readonly complete: boolean };
export type HostUploadWriteParams = HostUploadParams & {
  readonly offset: number;
  readonly data: string;
  readonly sha256: string;
};
export type HostArtifactParams = HostSessionParams & { readonly artifactId: string };
export type HostArtifactInfo = HostFileInfo & { readonly id: string; readonly mediaType: string };
export type HostReadRange = { readonly offset: number; readonly length: number };
/** Base64, SHA-256 of this chunk, and total size in bytes. Length is capped at HOST_LIMITS.chunkBytes. */
export type HostChunk = { readonly data: string; readonly sha256: string; readonly size: number };
export type HostPayloadPart = { readonly id: string; readonly part: number; readonly parts: number; readonly text: string };
/** A checked, absolute path. Only the client on the same machine may hand it to an OS application. */
export type HostPath = { readonly path: string };

/** Short-lived, connection-owned audio. Neither a server path nor a provider URL crosses the wire. */
export type SpeechClip = {
  readonly clipId: string;
  readonly mediaType: "audio/mpeg";
  readonly size: number;
  readonly sha256: string;
  readonly expiresAt: number;
};
export type SpeechPlaybackResult = {
  readonly clipId: string;
  readonly outcome: "played" | "stopped" | "failed";
};
