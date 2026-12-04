// 库面板的纯函数：分组、文件名、产出者、日期。
import type { SpaceLibraryEntry, SpaceMemberView } from "@actspace/shared";

export type LibraryGroups = { readonly artifacts: readonly SpaceLibraryEntry[]; readonly added: readonly SpaceLibraryEntry[] };

const newestFirst = (a: SpaceLibraryEntry, b: SpaceLibraryEntry) => b.modifiedAt.localeCompare(a.modifiedAt) || a.path.localeCompare(b.path);

/** 「Agent 的产出」和「你放进去的」，各自按修改时间新的在前。 */
export function groupLibrary(entries: readonly SpaceLibraryEntry[]): LibraryGroups {
  return {
    artifacts: entries.filter((entry) => entry.origin === "artifact").sort(newestFirst),
    added: entries.filter((entry) => entry.origin === "added").sort(newestFirst),
  };
}

export const fileNameOf = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/**
 * 产出者：`SpaceLibraryEntry` 没有这个字段，只能从路径里看——第一段正好是某个成员的 agentId 才知道。
 * 看不出来返回 null（那一行就不写「来自」）。
 */
export function producerOf(entry: SpaceLibraryEntry, members: readonly SpaceMemberView[]): string | null {
  if (entry.origin !== "artifact") return null;
  const segments = entry.path.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  return members.find((member) => member.agentId === segments[0])?.name ?? null;
}

/** 「今天」「昨天」「12月4日」「2025年12月4日」。 */
export function libraryDate(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now);
  const dayOf = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diffDays = Math.round((dayOf(today) - dayOf(date)) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === today.getFullYear() ? md : `${date.getFullYear()}年${md}`;
}
