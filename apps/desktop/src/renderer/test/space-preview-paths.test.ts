import { expect, it } from "vitest";
import { previewLabels } from "../components/space/model/preview-labels";
import type { PreviewTab } from "../components/space/model/space-right-panel";

function image(id: string, relativePath: string): PreviewTab {
  return { id, kind: "image", title: relativePath.split("/").at(-1)!, relativePath, src: "" };
}

it("只给打开的同名文件加目录，根目录与重复的深层目录都能区分", () => {
  const deepPath = `初稿/${"assets/".repeat(10)}logo.png`;
  const items = previewLabels([
    image("a", deepPath),
    image("b", "定稿/assets/logo.png"),
    image("c", "logo.png"),
    image("d", "初稿/banner.png"),
  ]);
  expect(items.map((item) => item.labelSuffix)).toEqual(["（初稿）", "（定稿）", "（根目录）", ""]);
  expect(items[0].labelHint).toBe(deepPath);
});

it("同一相对路径的不同来源也可区分，不把内部标识拼进标签", () => {
  const items = previewLabels([image("a", "图片/logo.png"), image("b", "图片/logo.png")]);
  expect(items.map((item) => item.labelSuffix)).toEqual(["（图片 1）", "（图片 2）"]);
});

it("本轮改动不参与文件重名判断", () => {
  const review: PreviewTab = {
    id: "review", kind: "turnReview", title: "本轮改动", sessionId: null, index: 0, revision: 1,
    changes: { files: [], additions: 0, deletions: 0 },
  };
  expect(previewLabels([review, image("file", "目录/本轮改动")]).map((item) => item.labelSuffix)).toEqual(["", ""]);
});
