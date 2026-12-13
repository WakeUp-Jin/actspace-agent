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

/** Copy plain text only. The service checks the real path, full file size and binary content on each read. */
export type HostTextChunkParams = import("../ipc/workspace-files").WorkspaceReadFileInput & HostReadRange;
type MarkdownInput = import("../ipc/workspace-files").WorkspaceWriteMarkdownFileInput;
type MarkdownTarget = Omit<MarkdownInput, "content">;
/** Bind the temporary bytes to this connection and this checked, existing Markdown target. */
export type HostMarkdownBegin = MarkdownTarget & Pick<HostFileInfo, "size" | "sha256">;
export type HostMarkdownWriteId = { readonly writeId: string };
export type HostMarkdownProgress = HostMarkdownWriteId & { readonly offset: number };
/** Sequential UTF-8 bytes, base64 encoded. The digest is for this chunk only. */
export type HostMarkdownChunk = HostMarkdownProgress & Pick<HostUploadWriteParams, "data" | "sha256">;
/** One atomic save operation. Use a completed transfer instead of inline content if the frame would overflow. */
export type HostMarkdownSave =
  | (MarkdownInput & { readonly writeId?: never })
  | (MarkdownTarget & HostMarkdownWriteId & { readonly content?: never });
