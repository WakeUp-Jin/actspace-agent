import type { HandReadOutputParams, HandReadOutputResult } from "@actspace/shared/host-protocol";

export type ReadRange = (sessionId: string, artifactId: string, offset: number, length: number) => Promise<{
  readonly bytes: Uint8Array; readonly size: number; readonly mediaType: string;
  readonly owner: { readonly callId: string; readonly name: string; readonly purpose?: "full-output" };
}>;

export function outputId(artifactId: string, callId: string): string {
  return `out_${artifactId}_${Buffer.from(callId).toString("base64url")}`;
}

/** The store validates the session and file integrity. Check the original call even after result eviction. */
export async function readOutput(
  handSessionId: string, params: HandReadOutputParams, readRange: ReadRange, allowed: (tool: string) => boolean,
): Promise<HandReadOutputResult> {
  const { id, offset = 0, length = 16 * 1024 } = params;
  const match = /^out_([0-9a-f-]{36})_([A-Za-z0-9_-]+)$/u.exec(id);
  if (!match || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > 65536) {
    throw new Error("Invalid output id or range.");
  }
  const { bytes, size, mediaType, owner } = await readRange(handSessionId, match[1]!, offset, Math.max(length, 4));
  if (owner.purpose !== "full-output" || mediaType !== "text/plain" || outputId(match[1]!, owner.callId) !== id || !allowed(owner.name)) {
    throw new Error("Output is not available for this call.");
  }
  // Offset and length count UTF-8 bytes. If even one character would not fit, return just that character.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let text = decoder.decode(bytes.subarray(0, length), { stream: true });
  for (let i = length; text === "" && i < bytes.length; i++) text = decoder.decode(bytes.subarray(i, i + 1), { stream: true });
  const nextOffset = offset + Buffer.byteLength(text);
  return { text, offset, nextOffset, eof: nextOffset >= size };
}
