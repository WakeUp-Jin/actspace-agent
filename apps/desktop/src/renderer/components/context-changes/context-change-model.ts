/**
 * 上下文改动（文本条目的追加、覆盖、新增 Skill）的纯函数：自进化页的「改了什么」和插件修改审批卡共用。
 * 后端给的 `diff` 是整段替换（旧文本每行 `-`、新文本每行 `+`），追加一句话也像整段重写，
 * 所以这里用 `defaultText` / `finalText` 重算一份按行的差异，再交给 `UnifiedDiffLines`。
 */
import type { ContextTextModification } from "@actspace/shared";
import type { PluginEditReviewContextChange } from "@actspace/shared/runtime-v2";

type ContextChangeMode = PluginEditReviewContextChange["mode"];

export const CONTEXT_MODE_CHIP: Record<ContextChangeMode, string> = {
  append: "追加",
  replace: "覆盖",
  "skill-add": "新增",
  "skill-replace": "覆盖",
  delete: "移除",
};

/** 包里的上下文文件（`bundles/<包>/context/…`）；Skill 目录里除 SKILL.md 以外的附件不算，它们不在条目行里。 */
export function isContextEntryFile(path: string): boolean {
  return /^bundles\/[^/]+\/context\//.test(path) && !/^bundles\/[^/]+\/context\/skills\/[^/]+\/(?!SKILL\.md$)/.test(path);
}

/** 有上下文改动时，条目行已经把这些文件的改动写出来了，文件清单里不再重复。 */
export function filesBesidesContext<T extends { readonly path: string }>(files: readonly T[], changes: readonly unknown[] | undefined): readonly T[] {
  return changes && changes.length > 0 ? files.filter((file) => !isContextEntryFile(file.path)) : files;
}

const fmt = (value: number) => value.toLocaleString("en-US");

/** 常驻长度变化：`+120`、`−80`（用减号 U+2212，不是连字符）、`0`。 */
export function signedChars(value: number): string {
  return value > 0 ? `+${fmt(value)}` : value < 0 ? `−${fmt(-value)}` : "0";
}

export function totalResidentDelta(changes: readonly PluginEditReviewContextChange[]): number {
  return changes.reduce((sum, change) => sum + change.residentDelta, 0);
}

/** 「常驻 +N 字符」；整体没变时写「常驻不变」。 */
export function residentDeltaText(changes: readonly PluginEditReviewContextChange[]): string {
  const total = totalResidentDelta(changes);
  return total === 0 ? "常驻不变" : `常驻 ${signedChars(total)} 字符`;
}

/** 用量写法：负数是包的净贡献（覆盖变短），不是总长，写「净减少 N 字符」。 */
export function residentUsedText(used: number): string {
  return used < 0 ? `净减少 ${fmt(-used)} 字符` : `${fmt(used)} 字符`;
}

/** 评审里「批准后 现在 → 之后 / 上限」那一段；没有现状（旧 Host）时返回 null。 */
export function residentAfterText(changes: readonly PluginEditReviewContextChange[], resident: { used: number; limit: number } | undefined): string | null {
  if (!resident) return null;
  const after = resident.used + totalResidentDelta(changes);
  if (after < 0) return `批准后 ${residentUsedText(after)}`;
  return resident.used < 0 ? `批准后 ${fmt(after)} / ${fmt(resident.limit)}` : `批准后 ${fmt(resident.used)} → ${fmt(after)} / ${fmt(resident.limit)}`;
}

/** 审批卡一行里的「做什么」：`追加文本 tool/read_file/description`，多条写「等 N 个」；种类不同写「修改文本」。 */
export function contextHeadline(changes: readonly PluginEditReviewContextChange[]): string {
  const [first] = changes;
  if (!first) return "";
  const labels = new Set(changes.map((change) => change.mode === "delete" ? "去掉文本" : change.mode === "append" ? "追加文本" : change.mode === "replace" ? "覆盖文本" : change.mode === "skill-add" ? "新增 Skill" : "覆盖 Skill"));
  const label = labels.size === 1 ? [...labels][0]! : "修改文本";
  return changes.length === 1 ? `${label} ${first.entryId}` : `${label} ${first.entryId} 等 ${changes.length} 个`;
}

// ── 按行差异 ──

/** 默认文本很长时不做 LCS，退回后端给的整段差异。 */
const DIFF_CELL_LIMIT = 250_000;
const CONTEXT_LINES = 2;

type Op = { readonly t: " " | "+" | "-"; readonly s: string };

function lines(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

function lineOps(before: readonly string[], after: readonly string[]): Op[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const middle: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { middle.push({ t: " ", s: a[i]! }); i += 1; j += 1; }
    else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) { middle.push({ t: "-", s: a[i]! }); i += 1; }
    else { middle.push({ t: "+", s: b[j]! }); j += 1; }
  }
  while (i < a.length) { middle.push({ t: "-", s: a[i]! }); i += 1; }
  while (j < b.length) { middle.push({ t: "+", s: b[j]! }); j += 1; }
  return [
    ...before.slice(0, head).map((s): Op => ({ t: " ", s })),
    ...middle,
    ...before.slice(before.length - tail).map((s): Op => ({ t: " ", s })),
  ];
}

/** 把差异里远离改动的不变行折成一行 `@@ 略去 N 行 @@`，改动前后各留两行。 */
function collapse(ops: readonly Op[]): string[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, index) => {
    if (op.t === " ") return;
    for (let k = Math.max(0, index - CONTEXT_LINES); k <= Math.min(ops.length - 1, index + CONTEXT_LINES); k += 1) keep[k] = true;
  });
  const out: string[] = [];
  let skipped = 0;
  ops.forEach((op, index) => {
    if (keep[index]) {
      if (skipped > 0) { out.push(`@@ 略去 ${skipped} 行 @@`); skipped = 0; }
      out.push(`${op.t}${op.s}`);
    } else skipped += 1;
  });
  if (skipped > 0) out.push(`@@ 略去 ${skipped} 行 @@`);
  return out;
}

/** 给 `UnifiedDiffLines` 的差异文本：改动行着色，不变的上下文行不着色。 */
export function contextChangeDiff(change: Pick<PluginEditReviewContextChange, "defaultText" | "finalText" | "diff">): string {
  if (change.defaultText === change.finalText) return change.diff;
  const before = lines(change.defaultText);
  const after = lines(change.finalText);
  if (before.length * after.length > DIFF_CELL_LIMIT) return change.diff;
  return collapse(lineOps(before, after)).join("\n");
}

/** 上下文面板条目标题后的小标记：「包名 · 追加」；几个包都改过这一条时写第一个，后面接「等 N 个」。 */
export function modifiedByLabel(modifiedBy: readonly ContextTextModification[] | undefined): string | null {
  const [first] = modifiedBy ?? [];
  if (!first) return null;
  const label = `${first.bundle} · ${CONTEXT_MODE_CHIP[first.mode]}`;
  return modifiedBy!.length > 1 ? `${label} 等 ${modifiedBy!.length} 个` : label;
}
