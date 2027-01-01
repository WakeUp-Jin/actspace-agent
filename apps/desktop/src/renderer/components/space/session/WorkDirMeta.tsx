import { Folder } from "lucide-react";

/**
 * 成员头部的工作目录：图标和「工作目录 ·」保持单行，路径使用完整文本自然换行。
 * 路径占满剩余行宽并优先在路径分隔、空格等自然断点折行，超长连续目录名也允许断开；特别窄时整条路径落到下一行。
 */
export function WorkDirMeta({ workDir }: { workDir: string }) {
  return (
    <span className="flex min-w-0 max-w-full items-start gap-1.5" title={workDir} data-member-workdir>
      <Folder size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
        <span className="shrink-0 whitespace-nowrap" data-member-workdir-label>工作目录 ·</span>
        <b className="min-w-0 flex-1 min-w-16 font-medium text-text-muted [overflow-wrap:anywhere]" data-member-workdir-path>{workDir}</b>
      </span>
    </span>
  );
}
