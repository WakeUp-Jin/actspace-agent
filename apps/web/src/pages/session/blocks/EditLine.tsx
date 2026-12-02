import type { MessageBlock } from "@actspace/shared";
import { isFailedBlock, isRunningBlock } from "../timeline-model";
import { ToolLine } from "./ToolLine";

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** 文件改动只显示一行「编辑了 nginx.conf +3 −1」，不能展开看 diff。 */
export function EditLine({ block }: { readonly block: Extract<MessageBlock, { kind: "edit_diff" | "write_diff" }> }) {
  const running = isRunningBlock(block);
  const verb = block.kind === "edit_diff" ? (running ? "正在编辑" : "编辑了") : running ? "正在写入" : "写入了";
  return (
    <ToolLine
      verb={verb}
      target={baseName(block.filePath)}
      title={block.errorMessage ? `${block.filePath}：${block.errorMessage}` : block.filePath}
      running={running}
      error={isFailedBlock(block)}
      extra={block.status === "completed" || block.status === undefined ? <><span className="tl-add">+{block.additions}</span><span className="tl-del">−{block.deletions}</span></> : null}
    />
  );
}
