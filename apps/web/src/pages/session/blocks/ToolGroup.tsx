import { useState } from "react";
import type { MessageBlock } from "@actspace/shared";
import { groupItemLine, groupLabel, isFailedBlock, isRunningBlock, type GroupKind } from "../timeline-model";
import { ToolLine } from "./ToolLine";

/** 合并后的工具行：「读取了 3 个文件」「搜索了 2 次」「执行了 4 个命令」（没开始、拒绝或取消的命令不算执行，结果未知的单独一类）；点开逐条显示，运行中的行转圈。 */
export function ToolGroup({ group, blocks }: { readonly group: GroupKind; readonly blocks: readonly MessageBlock[] }) {
  const [open, setOpen] = useState(false);
  const running = blocks.some(isRunningBlock);
  return (
    <ToolLine verb={groupLabel(group, blocks)} running={running} open={open} onToggle={() => setOpen(value => !value)}>
      <div className="tl-sub">
        {blocks.map(block => {
          const line = groupItemLine(block);
          const failed = isFailedBlock(block);
          return (
            <div key={block.renderKey ?? block.id} className="tl" data-error={failed || undefined}>
              {isRunningBlock(block) ? <span aria-hidden className="spinner" /> : null}
              {line.verb ? <span className="tl-verb">{line.verb}</span> : null}
              <span className={line.mono ? "tl-target tl-mono" : "tl-target"} title={line.target}>{line.target}</span>
            </div>
          );
        })}
      </div>
    </ToolLine>
  );
}
