import type { MessageBlock } from "@actspace/shared";
import type { TranscriptItem } from "../../../sessions/transcript-model";
import { buildProcessRows, formatWorkedZh, groupItemLine, groupLabel } from "../timeline-model";

const block = (kind: string, id: string, extra: Record<string, unknown> = {}) => ({ kind, id, renderKey: `turn:r:tool:${id}`, createdAt: "2026-12-03T00:00:00.000Z", status: "completed", ...extra }) as unknown as MessageBlock;
const item = (b: MessageBlock): TranscriptItem => ({ type: "block", key: b.id, block: b });

it("merges adjacent tools of one kind and keeps other blocks on their own row", () => {
  const rows = buildProcessRows([item(block("read", "a", { filePath: "/a" })), item(block("read", "b", { filePath: "/b" })), item(block("grep", "c", { pattern: "x" })), item(block("thinking", "t")), item(block("bash", "d", { command: "ls" }))], new Set());
  expect(rows.map(row => row.type === "group" ? `${row.group}:${row.blocks.length}` : row.type)).toEqual(["read:2", "search:1", "item", "bash:1"]);
});

it("replaces a pending bash row with its approval row and splits the group around it", () => {
  const rows = buildProcessRows([item(block("bash", "a", { command: "ls" })), item(block("bash", "b", { command: "rm" })), item(block("bash", "c", { command: "pwd" }))], new Set(["b"]));
  expect(rows.map(row => row.type === "group" ? `group:${row.blocks.length}` : row.type)).toEqual(["group:1", "approval", "group:1"]);
});

it("keeps a pending non-bash tool visible and puts its approval after it", () => {
  const rows = buildProcessRows([item(block("write_diff", "w", { filePath: "/a", additions: 1, deletions: 0 }))], new Set(["w"]));
  expect(rows.map(row => row.type)).toEqual(["item", "approval"]);
});

it("labels groups and detail lines in Chinese", () => {
  expect(groupLabel("read", 3)).toBe("读取了 3 个文件");
  expect(groupLabel("search", 2)).toBe("搜索了 2 次");
  expect(groupLabel("bash", 4)).toBe("执行了 4 个命令");
  expect(groupItemLine(block("bash", "a", { command: "ls -la" }))).toEqual({ verb: "", target: "ls -la", mono: true });
  expect(groupItemLine(block("grep", "g", { pattern: "foo", scope: "src" }))).toEqual({ verb: "搜索", target: "foo（src）", mono: false });
});

it("formats the worked time", () => {
  expect(formatWorkedZh(134_000)).toBe("工作了 2 分 14 秒");
  expect(formatWorkedZh(120_000)).toBe("工作了 2 分");
  expect(formatWorkedZh(9_000)).toBe("工作了 9 秒");
  expect(formatWorkedZh(undefined)).toBe("查看过程");
  expect(formatWorkedZh(0)).toBe("查看过程");
});
