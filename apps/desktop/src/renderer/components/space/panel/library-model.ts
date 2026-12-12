// 库面板的纯函数：行尾的「谁 · 时间」、文件类型。写法见 docs/design-docs/多智能体协作/front-space-库.md §2。
import { serverAgentId, type SpaceLibraryEntry } from "@actspace/shared";

const DAY_MS = 86_400_000;
const pad = (value: number): string => String(value).padStart(2, "0");
const dayStart = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** 今天写 `HH:mm`，昨天写「昨天」，今年更早写「12月4日」，往年加年份「2025年12月4日」。 */
export function libraryTime(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now);
  const diffDays = Math.round((dayStart(today) - dayStart(date)) / DAY_MS);
  if (diffDays === 0) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (diffDays === 1) return "昨天";
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === today.getFullYear() ? monthDay : `${date.getFullYear()}年${monthDay}`;
}

/** 行尾灰字：「发布助手 · 10:02」；名字（协调 Agent、已移出的成员也一样）取交付记录里留的。 */
export function libraryTail(entry: Pick<SpaceLibraryEntry, "deliveredBy" | "deliveredAt">, now: number = Date.now()): string {
  const time = libraryTime(entry.deliveredAt, now);
  return time ? `${entry.deliveredBy.name} · ${time}` : entry.deliveredBy.name;
}

/** 服务器发来的文件：行尾发送者是服务器头像、名字和「服务器」胶囊，时间单独放后面。 */
export function libraryServerSender(entry: Pick<SpaceLibraryEntry, "from" | "deliveredBy" | "deliveredAt">, now: number = Date.now()): { readonly agentId: string; readonly name: string; readonly time: string } | null {
  if (!entry.from) return null;
  return { agentId: serverAgentId(entry.from.hostId), name: entry.deliveredBy.name, time: libraryTime(entry.deliveredAt, now) };
}

export type LibraryFileKind = "text" | "image" | "code" | "file";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "heic"]);
const CODE_EXT = new Set(["html", "htm", "css", "js", "jsx", "mjs", "cjs", "ts", "tsx", "json", "yaml", "yml", "toml", "xml", "py", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "sh", "sql", "rb", "php", "vue"]);
const TEXT_EXT = new Set(["md", "markdown", "txt", "rtf", "doc", "docx", "pdf", "log", "csv", "tsv"]);

/** 按扩展名挑图标：文档、图片、代码，其余用通用文件图标。 */
export function libraryFileKind(name: string): LibraryFileKind {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (IMAGE_EXT.has(ext)) return "image";
  if (CODE_EXT.has(ext)) return "code";
  if (TEXT_EXT.has(ext)) return "text";
  return "file";
}
