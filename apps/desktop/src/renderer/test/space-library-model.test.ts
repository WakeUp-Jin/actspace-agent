import { describe, expect, it } from "vitest";
import { libraryFileKind, libraryTail, libraryTime } from "../components/space/panel/library-model";

// 全部用本地时间构造，测试不随时区变。
const at = (year: number, month: number, day: number, hour = 0, minute = 0): Date => new Date(year, month - 1, day, hour, minute);
const NOW = at(2026, 12, 6, 15, 30);

describe("库的时间写法", () => {
  it("今天 HH:mm，昨天，今年更早 M月D日，往年加年份", () => {
    expect(libraryTime(at(2026, 12, 6, 10, 2).toISOString(), NOW.getTime())).toBe("10:02");
    expect(libraryTime(at(2026, 12, 6, 0, 5).toISOString(), NOW.getTime())).toBe("00:05");
    expect(libraryTime(at(2026, 12, 5, 23, 59).toISOString(), NOW.getTime())).toBe("昨天");
    expect(libraryTime(at(2026, 12, 4, 8).toISOString(), NOW.getTime())).toBe("12月4日");
    expect(libraryTime(at(2026, 1, 2, 8).toISOString(), NOW.getTime())).toBe("1月2日");
    expect(libraryTime(at(2025, 3, 2, 8).toISOString(), NOW.getTime())).toBe("2025年3月2日");
    expect(libraryTime("坏的", NOW.getTime())).toBe("");
  });

  it("行尾写「谁 · 时间」；已移出的成员和协调 Agent 照样写名字；时间读不出来只写名字", () => {
    const deliveredAt = at(2026, 12, 6, 9, 47).toISOString();
    expect(libraryTail({ deliveredAt, deliveredBy: { role: "member", agentId: "a", name: "发布助手", removed: false } }, NOW.getTime())).toBe("发布助手 · 09:47");
    expect(libraryTail({ deliveredAt, deliveredBy: { role: "member", agentId: "a", name: "已走的人", removed: true } }, NOW.getTime())).toBe("已走的人 · 09:47");
    expect(libraryTail({ deliveredAt, deliveredBy: { role: "coordinator", name: "协调 Agent", removed: false } }, NOW.getTime())).toBe("协调 Agent · 09:47");
    expect(libraryTail({ deliveredAt: "坏的", deliveredBy: { role: "coordinator", name: "协调 Agent", removed: false } }, NOW.getTime())).toBe("协调 Agent");
  });
});

describe("库的文件图标", () => {
  it("按扩展名分文档、图片、代码，其余通用", () => {
    expect(libraryFileKind("release-notes.md")).toBe("text");
    expect(libraryFileKind("cover.PNG")).toBe("image");
    expect(libraryFileKind("e2e-report.html")).toBe("code");
    expect(libraryFileKind("archive.zip")).toBe("file");
    expect(libraryFileKind("Makefile")).toBe("file");
    expect(libraryFileKind(".env")).toBe("file");
  });
});
