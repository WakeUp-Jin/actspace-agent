import { countSteps, formatProcessLabel, type MessageBlock } from "@actspace/shared";
import type { TranscriptItem } from "../../../sessions/transcript-model";
import { buildProcessRows, groupItemLine, groupLabel, isFailedBlock } from "../timeline-model";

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
  const many = (kind: string, count: number) => Array.from({ length: count }, (_, index) => block(kind, `m${index}`));
  expect(groupLabel("read", many("read", 3))).toBe("读取了 3 个文件");
  expect(groupLabel("search", many("grep", 2))).toBe("搜索了 2 次");
  expect(groupLabel("bash", many("bash", 4))).toBe("执行了 4 个命令");
  expect(groupItemLine(block("bash", "a", { command: "ls -la" }))).toEqual({ verb: "", target: "ls -la", mono: true });
  expect(groupItemLine(block("grep", "g", { pattern: "foo", scope: "src" }))).toEqual({ verb: "搜索", target: "foo · src", mono: false });
});

it("splits commands into executed, not executed (denied / expired / notExecuted) and cancelled, live or after a refresh", () => {
  const denied = block("bash", "d", { command: "rm x", status: "denied" });
  const live = block("bash", "l", { command: "rm y", status: "denied", notExecuted: true });
  const cancelled = block("bash", "c", { command: "sleep 9", status: "cancelled" });
  const cancelledBefore = block("bash", "cb", { command: "ls", status: "cancelled", notExecuted: true });
  const expired = block("bash", "e", { command: "ls", status: "expired" });
  const ran = block("bash", "r", { command: "pwd" });
  const failed = block("bash", "f", { command: "false", status: "failed" });
  expect(groupLabel("bash", [denied])).toBe("未执行 1 个命令");
  expect(groupLabel("bash", [live])).toBe("未执行 1 个命令");
  expect(groupLabel("bash", [denied, expired, cancelledBefore])).toBe("未执行 3 个命令");
  expect(groupLabel("bash", [cancelled])).toBe("取消 1 个命令");
  expect(groupLabel("bash", [ran, failed, cancelled])).toBe("执行了 2 个命令，取消 1 个");
  expect(groupLabel("bash", [ran, denied, ran])).toBe("执行了 2 个命令，未执行 1 个");
  expect(groupLabel("bash", [ran, denied, cancelled])).toBe("执行了 1 个命令，未执行 1 个，取消 1 个");
  expect(groupLabel("bash", [denied, cancelled])).toBe("未执行 1 个命令，取消 1 个");
  expect(groupItemLine(denied)).toEqual({ verb: "已拒绝", target: "rm x", mono: true });
  expect(groupItemLine(cancelled).verb).toBe("已停止");
  expect(groupItemLine(cancelledBefore).verb).toBe("未执行");
  expect(groupItemLine(expired).verb).toBe("已过期");
  expect(groupItemLine(live).verb).toBe("已拒绝");
  expect(groupItemLine(ran).verb).toBe("");
  expect(groupItemLine(failed).verb).toBe("");
});

it("keeps not-started as not executed and outcome-unknown as its own class, never executed", () => {
  const notStarted = block("bash", "n", { command: "rm z", status: "not-started", notExecuted: true });
  const notStartedBare = block("bash", "nb", { command: "rm z", status: "not-started" });
  const unknown = block("bash", "u", { command: "make", status: "outcome-unknown" });
  const ran = block("bash", "r", { command: "pwd" });
  expect(groupLabel("bash", [notStarted])).toBe("未执行 1 个命令");
  expect(groupLabel("bash", [notStartedBare])).toBe("未执行 1 个命令");
  expect(groupLabel("bash", [unknown])).toBe("结果未知 1 个命令");
  expect(groupLabel("bash", [ran, notStarted, unknown])).toBe("执行了 1 个命令，未执行 1 个，结果未知 1 个");
  expect(groupLabel("bash", [notStarted, unknown])).toBe("未执行 1 个命令，结果未知 1 个");
  expect(groupItemLine(notStartedBare).verb).toBe("未执行");
  expect(groupItemLine(notStarted).verb).toBe("未执行");
  expect(groupItemLine(unknown)).toEqual({ verb: "结果未知", target: "make", mono: true });
  expect(isFailedBlock(unknown)).toBe(true);
  expect(isFailedBlock(notStarted)).toBe(false);
  const read = block("read", "rd", { filePath: "a.ts" });
  const readUnknown = block("read", "ru", { filePath: "b.ts", status: "outcome-unknown" });
  const grepUnknown = block("grep", "gu", { pattern: "x", status: "outcome-unknown" });
  expect(groupLabel("read", [read, readUnknown])).toBe("读取了 1 个文件，结果未知 1 个");
  expect(groupLabel("read", [readUnknown])).toBe("结果未知 1 个文件");
  expect(groupLabel("search", [grepUnknown])).toBe("结果未知 1 次搜索");
  expect(groupItemLine(readUnknown)).toEqual({ verb: "结果未知", target: "b.ts", mono: false });
  expect(groupItemLine(read).verb).toBe("读取");
});

it("formats the worked time", () => {
  expect(formatProcessLabel(23, 134_000)).toBe("过程 · 23 步 · 2 分 14 秒");
  expect(formatProcessLabel(1, 120_000)).toBe("过程 · 1 步 · 2 分");
  expect(formatProcessLabel(0, 9_000)).toBe("过程 · 9 秒");
  expect(formatProcessLabel(3, undefined)).toBe("过程 · 3 步");
  expect(formatProcessLabel(undefined, 0)).toBe("过程");
  expect(countSteps((["thinking", "assistant", "todo", "bash", "read", "edit_diff", "agent"] as const).map(kind => ({ kind }) as MessageBlock))).toBe(4);
});
