import { cn } from "./cn";

/**
 * 把路径切成「前段 / 倒数第二级 / 末级」三段，分隔符跟着后一段。POSIX 和 Windows 通用。
 * 三段拼起来永远等于原路径。
 */
export function splitPathForTruncation(path: string): { head: string; parent: string; leaf: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const lastSeparator = (end: number) => Math.max(trimmed.lastIndexOf("/", end), trimmed.lastIndexOf("\\", end));
  const leafStart = lastSeparator(trimmed.length - 1);
  if (leafStart <= 0) return { head: "", parent: "", leaf: path };
  const parentStart = lastSeparator(leafStart - 1);
  return {
    head: parentStart > 0 ? path.slice(0, parentStart) : "",
    parent: path.slice(Math.max(parentStart, 0), leafStart),
    leaf: path.slice(leafStart),
  };
}

/**
 * 单行路径：放得下时完整显示，放不下时省略中间。纯 CSS，不量布局：
 * 三段是 flex 子项，收缩权重差几个数量级，所以先缩前段，缩到底再缩倒数第二级，最后才缩末级目录。
 * 读屏和复制拿到的是另放的一份完整路径。
 */
export function PathText({ path, className }: { path: string; className?: string }) {
  const { head, parent, leaf } = splitPathForTruncation(path);
  // 太短的段不让缩：3ch 的下限比它本身还宽，会撑出空隙。
  const shrinkable = (part: string, weight: string) => (part.length > 3 ? cn("min-w-[3ch] truncate", weight) : "shrink-0");
  return (
    <span className={cn("relative flex min-w-0 whitespace-pre", className)}>
      <span className="sr-only">{path}</span>
      <span aria-hidden="true" className="flex min-w-0 select-none">
        {head ? <span data-path-part="head" className={shrinkable(head, "shrink-[1000000000]")}>{head}</span> : null}
        {parent ? <span data-path-part="parent" className={shrinkable(parent, "shrink-[100000]")}>{parent}</span> : null}
        <span data-path-part="leaf" className="min-w-0 truncate">{leaf}</span>
      </span>
    </span>
  );
}
