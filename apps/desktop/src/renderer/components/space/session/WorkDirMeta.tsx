import { Folder } from "lucide-react";

/**
 * 成员头部的工作目录：图标和「工作目录 ·」保持单行，路径使用完整文本自然换行。
 * 路径按目录分隔符分段：短段作为整体优先在 /、\ 等目录边界换行，放不下的短末级目录不被拆开；
 * 超长连续目录名仍是单个段，在段内断行兜底。空白用 pre-wrap 原样保留，选定和复制都不丢字符；
 * 分段只使用元素边界，不插入文本节点或零宽字符，DOM、title、选区与复制文本逐字一致。
 * 路径列首选宽度为内容宽度与 96px（6rem）的较小值：长路径在同行剩余空间不足 96px 时整条落到下一行，
 * 并可在整行内收缩；短路径和默认文案不预留 96px，仍与模型项同行。避免不同字体度量在临界窄宽把路径挤成过窄的一列。
 */
function segmentsOf(workDir: string): readonly string[] {
  const segments: string[] = [];
  let start = 0;
  for (let index = 0; index < workDir.length; index += 1) {
    const char = workDir[index];
    if ((char === "/" || char === "\\") && index > start) {
      segments.push(workDir.slice(start, index + 1));
      start = index + 1;
    }
  }
  segments.push(workDir.slice(start));
  return segments;
}

export function WorkDirMeta({ workDir }: { workDir: string }) {
  return (
    <span className="flex min-w-0 max-w-full items-start gap-1.5" title={workDir} data-member-workdir>
      <Folder size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-wrap items-start gap-x-1.5">
        <span className="shrink-0 whitespace-nowrap" data-member-workdir-label>工作目录 ·</span>
        <b className="min-w-16 max-w-full grow shrink basis-[calc-size(auto,min(size,96px))] font-medium text-text-muted [overflow-wrap:anywhere]" data-member-workdir-path>
          {segmentsOf(workDir).map((segment, index) => (
            <span key={index} className="inline-block max-w-full whitespace-pre-wrap align-top [overflow-wrap:anywhere]">{segment}</span>
          ))}
        </b>
      </span>
    </span>
  );
}
