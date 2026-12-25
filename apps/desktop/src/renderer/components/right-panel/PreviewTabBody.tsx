import { TurnReviewView } from "../turn-tail/TurnReviewView";
import { CodeRenderView } from "./CodeRenderView";
import type { RightPanelTab } from "./RightPanelContext";

/** 预览类标签的内容（图片、文本、某一轮改动），普通会话和 Space 的右栏共用。 */
export function PreviewTabBody({ tab }: { tab: Extract<RightPanelTab, { kind: "image" | "text" | "turnReview" }> }) {
  if (tab.kind === "turnReview") return <TurnReviewView tab={tab} />;
  if (tab.kind === "text") return <CodeRenderView content={tab.content} />;
  // 路径在文件操作栏里，图片视图不再自带 path 工具条，避免相邻两行重复同一路径。
  return (
    <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-surface-subtle p-4">
      <img src={tab.src} alt={tab.relativePath ?? "预览图片"} className="max-h-full max-w-full object-contain" />
    </div>
  );
}
