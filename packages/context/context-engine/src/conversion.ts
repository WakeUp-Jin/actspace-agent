import { resolveText } from "./texts.js";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { readFileReferenceBlocks, readResponseExcerptBlocks, renderFileReferencesForModel, renderResponseExcerptForModel } from "@actspace/shared";
import type { LlmMessage, LlmContentBlock } from "@actspace/llm-service";
import type { ArtifactResolver } from "./types.js";
import type { ToolImageSelection } from "./tool-images.js";

// Bound additional Host lookups to one full batch of recent user uploads, even on failure.
// Collect in the existing conversion pass. Older pictures retain their normal visual input.
const MAX_USER_IMAGE_PATHS = 10;
type ImageOriginal = { mediaType: string; path?: string };

type ConversionOptions = {
  resolveArtifact?: ArtifactResolver;
  texts?: import("@actspace/shared").ContextTextsService;
  images?: ToolImageSelection;
  includeUserImagePaths?: boolean;
};

export async function convertMessages(values: readonly RuntimeJsonValue[], sessionId: string, options: ConversionOptions = {}): Promise<readonly LlmMessage[]> {
    const { resolveArtifact, texts, images, includeUserImagePaths } = options;
    const getText = texts ? (id: string, variables?: import("@actspace/shared").ContextTextVariables) => texts.get(id, variables) : undefined;
    const paths = new Map<string, string>();
    const originals = new Map<string, ImageOriginal>();
    for (const value of values) {
      if (!isRecord(value) || !Array.isArray(value.content)) continue;
      for (const block of value.content) {
        if (!isRecord(block) || block.type !== "artifact" || typeof block.text === "string" || !isRecord(block.artifact)) continue;
        if (value.role === "tool" && block.imageHistory !== undefined) {
          images?.consider(value.callId, block);
          continue;
        }
        const { artifactId, mediaType } = block.artifact;
        if (typeof artifactId !== "string" || typeof mediaType !== "string") continue;
        if (mediaType.startsWith("image/")) {
          if (includeUserImagePaths && resolveArtifact && value.role === "user") {
            originals.delete(artifactId);
            originals.set(artifactId, { mediaType });
            if (originals.size > MAX_USER_IMAGE_PATHS) originals.delete(originals.keys().next().value!);
          }
          continue;
        }
        if (paths.has(artifactId)) continue;
        if (resolveArtifact) {
          try {
            const file = await resolveArtifact(sessionId, artifactId);
            if (file.mediaType !== mediaType) throw new Error("Artifact media type mismatch.");
            paths.set(artifactId, JSON.stringify(file.path));
          } catch { paths.set(artifactId, ""); }
          const path = paths.get(artifactId)!;
          paths.set(artifactId, path ? resolveText("message/conversion/artifact-file-path", { path }, getText) : resolveText("message/conversion/artifact-file-unavailable", {}, getText));
        }
      }
    }
    if (resolveArtifact) {
      for (const [id, original] of originals) {
        try {
          const file = await resolveArtifact(sessionId, id);
          if (file.mediaType === original.mediaType) original.path = file.path;
        } catch { /* Missing or unauthorized. Never send an unverified path or request the missing bytes. */ }
      }
    }
    await images?.select(resolveArtifact);
    const messages = values.map((value) => toMessage(value, paths, originals, getText, images));
    const repaired: LlmMessage[] = [];
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      repaired.push(message);
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      const results = new Set<string>();
      let next = index + 1;
      while (messages[next]?.role === "tool") {
        const result = messages[next++];
        repaired.push(result);
        if (result.callId) results.add(result.callId);
      }
      index = next - 1;
      for (const block of message.content) {
        if (block.type === "tool-call" && !results.has(block.callId)) {
          const missing: LlmMessage = { role: "tool", callId: block.callId, content: resolveText("message/conversion/tool-result-missing", {}, getText) };
          repaired.push(missing);
        }
      }
    }
    return repaired;
  }

export function surfaceMessage(node: import("@actspace/session-journal").SessionSurfaceNodeV1): RuntimeJsonValue {
  if (node.kind === "user") return { role: "user", content: node.content };
  if (node.kind === "assistant") return { role: "assistant", content: node.content };
  return { role: "tool", callId: node.callId, content: node.content, isError: node.isError };
}
function toMessage(value: RuntimeJsonValue, paths: ReadonlyMap<string, string>, originals: ReadonlyMap<string, ImageOriginal>, getText?: import("@actspace/shared").ContextTextGetter, images?: ToolImageSelection): LlmMessage {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Readonly<Record<string, RuntimeJsonValue>>;
    if (record.role === "user" || record.role === "assistant" || record.role === "tool") return { role: record.role, content: toLlmContent(record.content, paths, getText, record.role === "tool" ? images : undefined, record.role === "user" ? originals : undefined), ...(record.role === "tool" && typeof record.callId === "string" ? { callId: record.callId } : {}) };
  }
  return { role: "user", content: typeof value === "string" ? value : JSON.stringify(value) ?? "null" };
}
function toLlmContent(value: RuntimeJsonValue | undefined, paths: ReadonlyMap<string, string>, getText?: import("@actspace/shared").ContextTextGetter, images?: ToolImageSelection, originals?: ReadonlyMap<string, ImageOriginal>): string | readonly LlmContentBlock[] {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return JSON.stringify(value ?? null) ?? "null";
  // 同一条消息里的文件引用合并成一段，出现在第一个 file-reference 块的位置。
  const fileReferences = readFileReferenceBlocks(value);
  let fileReferencesRendered = false;
  return value.flatMap((item): LlmContentBlock[] => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return [{ type: "text", text: JSON.stringify(item) ?? "null" }];
    const block = item as Readonly<Record<string, RuntimeJsonValue>>;
    if (block.type === "text" && typeof block.text === "string") return [{ type: "text", text: block.text }];
    if (block.type === "reasoning" && typeof block.text === "string") return [{ type: "reasoning", text: block.text, ...(typeof block.signature === "string" ? { signature: block.signature } : {}), ...(isRecord(block.replay) ? { replay: block.replay as never } : {}) }];
    if (block.type === "tool-call" && typeof block.callId === "string" && typeof block.name === "string") return [{ type: "tool-call", callId: block.callId, name: block.name, arguments: typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {}) }];
    if (block.type === "json") return [{ type: "text", text: JSON.stringify(block.value ?? null) }];
    if (block.type === "runtime-context" && isRecord(block.context)) return [{ type: "text", text: `<runtime_context>${JSON.stringify(block.context)}</runtime_context>` }];
    if (block.type === "file-reference") {
      if (fileReferencesRendered || fileReferences.length === 0) return [];
      fileReferencesRendered = true;
      return [{ type: "text", text: renderFileReferencesForModel(fileReferences, resolveText("message/conversion/file-reference-note", {}, getText)) }];
    }
    if (block.type === "response-excerpt") {
      const [excerpt] = readResponseExcerptBlocks([block]);
      return excerpt ? [{ type: "text", text: renderResponseExcerptForModel(excerpt) }] : [];
    }
    if (block.type === "artifact" && isRecord(block.artifact)) {
      if (block.imageHistory !== undefined) {
        const status = images?.status(block);
        if (status === "unavailable") return [{ type: "text", text: resolveText("message/conversion/tool-image-unavailable", {}, getText) }];
        if (status !== "selected") return [];
      }
      const { artifactId, mediaType } = block.artifact;
      if (typeof artifactId === "string" && typeof mediaType === "string") {
        if (mediaType.startsWith("image/")) {
          const image = { type: "image" as const, artifactId, mimeType: mediaType, ...(typeof block.label === "string" ? { alt: block.label } : {}) };
          const original = originals?.get(artifactId);
          if (!original || original.path === "") return [image];
          const name = JSON.stringify(image.alt ?? artifactId);
          if (!original.path || original.mediaType !== mediaType) {
            return [{ type: "text", text: resolveText("message/conversion/user-image-unavailable", { name }, getText) }];
          }
          const text = resolveText("message/conversion/user-image-path", { name, artifactId, path: JSON.stringify(original.path) }, getText);
          return [{ type: "text", text }, image];
        }
        if (typeof block.text === "string") {
          const label = typeof block.label === "string" ? block.label : "File";
          return [{ type: "text", text: `<attached_file name=${JSON.stringify(label)} media_type=${JSON.stringify(mediaType)}>\n${block.text}\n</attached_file>` }];
        }
        return [{ type: "text", text: resolveText("message/conversion/artifact-reference", { label: typeof block.label === "string" ? block.label : "File", mediaType, artifactId, pathNote: paths.get(artifactId) ?? resolveText("message/conversion/artifact-reference-unavailable", {}, getText) }, getText) }];
      }
    }
    return [{ type: "text", text: JSON.stringify(block) }];
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> { return value !== null && typeof value === "object" && !Array.isArray(value); }
