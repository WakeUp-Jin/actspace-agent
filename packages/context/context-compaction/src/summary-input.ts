import type { SessionSurfaceEntry } from "@actspace/session-journal";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";

// Only the summary projection is sanitized. Never edit the original model replay blocks.
function project(value: RuntimeJsonValue): RuntimeJsonValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.flatMap(item => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const block = item as Record<string, RuntimeJsonValue>;
      if (block.type === "runtime-context" || block.type === "reasoning" || (block.type === "artifact" && block.imageHistory !== undefined)) return [];
    }
    return [project(item)];
  });
  const record = value as Record<string, RuntimeJsonValue>;
  if (record.type === "reasoning") return null;
  return Object.fromEntries(Object.entries(record).map(([key, child]) => [key, project(child)]));
}

export function summaryText(value: RuntimeJsonValue, prior = false): string {
  if (typeof value === "string") return value;
  if (prior && value && typeof value === "object" && "text" in value && typeof value.text === "string") return value.text;
  return JSON.stringify(project(value));
}

// One pass over the selected Surface. Keep a tool batch together whenever it fits. The
// cursor moves only after success, so a rejected prefix can be shortened without loss.
export function summaryGroups(entries: readonly SessionSurfaceEntry[], summaryIds: readonly string[] = []) {
  const ids = new Set(summaryIds);
  const groups: { prior: boolean; text: string }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const { node } = entries[i];
    const prior = ids.has(node.messageId);
    const lines = [prior ? summaryText(node.content, true) : `${node.kind}: ${summaryText(node.content)}`];
    while (!prior && entries[i + 1]?.node.kind === "tool-result") lines.push(`tool-result: ${summaryText(entries[++i].node.content)}`);
    groups.push({ prior, text: lines.join("\n") });
  }
  return groups;
}

export type Cursor = { index: number; offset: number };

/** Budget the rendered prompt in UTF-8 bytes (two per estimated token). Providers can
 * tokenize differently. The caller halves the rejected prefix on explicit overflow. */
export function takePrefix(groups: ReturnType<typeof summaryGroups>, cursor: Cursor, bytes: number) {
  let { index, offset } = cursor;
  const prior: string[] = [], conversation: string[] = [];
  let used = 0;
  while (index < groups.length) {
    const group = groups[index];
    const target = group.prior ? prior : conversation;
    const room = bytes - used - (target.length ? 1 : 0);
    const remaining = group.text.length - offset;
    // Avoid rescanning an entire long suffix on each part.
    const fits = remaining <= room && Buffer.byteLength(group.text.slice(offset)) <= room;
    if (!fits && (prior.length || conversation.length)) break;
    let end = group.text.length;
    if (!fits) {
      // A single group larger than the budget is plain text, never a partial tool call on the wire.
      end = offset;
      let free = room;
      while (end < group.text.length) {
        const code = group.text.codePointAt(end)!;
        free -= code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        if (free < 0) break;
        end += code > 0xffff ? 2 : 1;
      }
      if (end === offset) throw new Error("Compaction model has insufficient space for the next summary fragment.");
    }
    const text = group.text.slice(offset, end);
    used += Buffer.byteLength(text) + (target.length ? 1 : 0);
    target.push(text);
    if (!fits) { offset = end; break; }
    index++;
    offset = 0;
  }
  return { prior: prior.join("\n"), conversation: conversation.join("\n"), next: { index, offset }, used };
}
