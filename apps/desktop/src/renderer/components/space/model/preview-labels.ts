import type { PreviewTab } from "./space-right-panel";

/** 只按当前成员打开的文件区分标题。目录从近到远找，不把附件或远端文件的内部 id 当作路径。 */
export function previewLabels(tabs: readonly PreviewTab[]) {
  const labels = tabs.map((tab) => ({
    label: tab.title,
    labelHint: tab.kind === "turnReview" ? undefined : tab.relativePath ?? tab.displayPath,
    labelSuffix: "",
  }));
  const files = labels.filter((_, index) => tabs[index].kind !== "turnReview");
  for (const group of Map.groupBy(files, (item) => item.label).values()) {
    if (group.length < 2) continue;
    const parents = group.map(({ labelHint }) => labelHint?.split(/[\\/]/).slice(0, -1).filter(Boolean).reverse() ?? []);
    const counts = new Map<string, number>();
    for (const dirs of parents) {
      for (const dir of new Set(dirs)) counts.set(dir, (counts.get(dir) ?? 0) + 1);
    }
    // 同名父目录尽量省略。路径完全一致，或没有目录可展示时按标签顺序编号。
    const byDirectory = Map.groupBy(group, (item, index) => {
      const dirs = parents[index];
      return dirs.find((dir) => counts.get(dir) === 1) ?? dirs[0] ?? (item.labelHint ? "根目录" : "");
    });
    for (const [directory, matches] of byDirectory) {
      matches.forEach((item, index) => {
        const suffix = matches.length === 1 ? directory : `${directory} ${index + 1}`.trimStart();
        if (suffix) item.labelSuffix = `（${suffix}）`;
        item.labelHint ??= item.label + item.labelSuffix;
      });
    }
  }
  return labels;
}
