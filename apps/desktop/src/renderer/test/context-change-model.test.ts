import { describe, expect, it } from "vitest";
import type { PluginEditReviewContextChange } from "@actspace/shared/runtime-v2";
import {
  contextChangeDiff, contextHeadline, filesBesidesContext, isContextEntryFile, modifiedByLabel,
  residentAfterText, residentDeltaText, residentUsedText, signedChars,
} from "../components/context-changes/context-change-model";

const change = (patch: Partial<PluginEditReviewContextChange> = {}): PluginEditReviewContextChange => ({
  entryId: "tool/read_file/description", mode: "append", defaultText: "读取文件。", finalText: "读取文件。\n大文件先分段读。", diff: "whole", residentDelta: 8, ...patch,
});

describe("上下文改动的文字", () => {
  it("常驻变化用真正的减号，负数不当成总长", () => {
    expect(signedChars(120)).toBe("+120");
    expect(signedChars(-1234)).toBe("\u22121,234");
    expect(signedChars(0)).toBe("0");
    expect(residentDeltaText([change({ residentDelta: 40 }), change({ residentDelta: -10 })])).toBe("常驻 +30 字符");
    expect(residentDeltaText([change({ residentDelta: 5 }), change({ residentDelta: -5 })])).toBe("常驻不变");
    expect(residentUsedText(2140)).toBe("2,140 字符");
    expect(residentUsedText(-320)).toBe("净减少 320 字符");
  });

  it("批准后的用量：正常写 现在 → 之后，净减少写净减少", () => {
    expect(residentAfterText([change({ residentDelta: 60 })], { used: 2140, limit: 8000 })).toBe("批准后 2,140 → 2,200 / 8,000");
    expect(residentAfterText([change({ residentDelta: -100 })], { used: -320, limit: 8000 })).toBe("批准后 净减少 420 字符");
    expect(residentAfterText([change({ residentDelta: 500 })], { used: -320, limit: 8000 })).toBe("批准后 180 / 8,000");
    expect(residentAfterText([change()], undefined)).toBeNull();
  });

  it("一行标题：单条写条目 id，多条写等 N 个，种类不同写修改文本", () => {
    expect(contextHeadline([])).toBe("");
    expect(contextHeadline([change()])).toBe("追加文本 tool/read_file/description");
    expect(contextHeadline([change({ mode: "replace" })])).toBe("覆盖文本 tool/read_file/description");
    expect(contextHeadline([change(), change({ entryId: "tool/grep/description" })])).toBe("追加文本 tool/read_file/description 等 2 个");
    expect(contextHeadline([change(), change({ entryId: "system/core/identity", mode: "replace" })])).toBe("修改文本 tool/read_file/description 等 2 个");
    expect(contextHeadline([change({ entryId: "skills/review", mode: "skill-add" })])).toBe("新增 Skill skills/review");
  });

  it("上下文面板的标记：包名 · 追加，几个包改过写等 N 个", () => {
    expect(modifiedByLabel(undefined)).toBeNull();
    expect(modifiedByLabel([])).toBeNull();
    expect(modifiedByLabel([{ bundle: "read-hints", mode: "append" }])).toBe("read-hints · 追加");
    expect(modifiedByLabel([{ bundle: "slim", mode: "replace" }])).toBe("slim · 覆盖");
    expect(modifiedByLabel([{ bundle: "a", mode: "append" }, { bundle: "b", mode: "append" }])).toBe("a · 追加 等 2 个");
  });
});

describe("文件清单", () => {
  it("上下文文件算条目行，Skill 附件不算", () => {
    expect(isContextEntryFile("bundles/kit/context/tool/read_file/description.md")).toBe(true);
    expect(isContextEntryFile("bundles/kit/context/skills/review/SKILL.md")).toBe(true);
    expect(isContextEntryFile("bundles/kit/context/skills/review/checklist.md")).toBe(false);
    expect(isContextEntryFile("bundles/kit/plugins/x/index.ts")).toBe(false);
  });

  it("有上下文改动时清单不再重复这些文件", () => {
    const files = [{ path: "bundles/kit/context/system.md" }, { path: "bundles/kit/plugins/x/index.ts" }];
    expect(filesBesidesContext(files, [change()])).toEqual([{ path: "bundles/kit/plugins/x/index.ts" }]);
    expect(filesBesidesContext(files, [])).toEqual(files);
    expect(filesBesidesContext(files, undefined)).toEqual(files);
  });
});

describe("按行差异", () => {
  it("追加一句话只标出新增的行，不把整段当重写", () => {
    expect(contextChangeDiff(change())).toBe(" 读取文件。\n+大文件先分段读。");
  });

  it("覆盖只标出改动的行，远处不变的行折成一行", () => {
    const before = Array.from({ length: 12 }, (_, index) => `行${index + 1}`);
    const after = before.map((line, index) => index === 6 ? "改过的行" : line);
    const diff = contextChangeDiff(change({ mode: "replace", defaultText: before.join("\n"), finalText: after.join("\n") })).split("\n");
    expect(diff).toEqual(["@@ 略去 4 行 @@", " 行5", " 行6", "-行7", "+改过的行", " 行8", " 行9", "@@ 略去 3 行 @@"]);
  });

  it("没有默认文本（新增的 Skill）全是新增行；删除全是删除行", () => {
    expect(contextChangeDiff(change({ mode: "skill-add", defaultText: "", finalText: "第一行\n第二行" }))).toBe("+第一行\n+第二行");
    expect(contextChangeDiff(change({ mode: "delete", defaultText: "旧的", finalText: "" }))).toBe("-旧的");
  });

  it("文本没变时退回后端给的差异；太长时也退回", () => {
    expect(contextChangeDiff(change({ defaultText: "同", finalText: "同" }))).toBe("whole");
    const long = Array.from({ length: 600 }, (_, index) => `a${index}`).join("\n");
    const longer = Array.from({ length: 600 }, (_, index) => `b${index}`).join("\n");
    expect(contextChangeDiff(change({ defaultText: long, finalText: longer }))).toBe("whole");
  });
});
