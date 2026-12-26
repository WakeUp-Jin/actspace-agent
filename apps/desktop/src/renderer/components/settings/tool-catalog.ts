/**
 * 工具清单单一来源。
 *
 * 由「工具」分区用于主 Agent 的全局开关，
 * 避免两处各维护一份工具名而漂移。普通项的 `name` 与 Runtime Tool Registry 注册名一致。
 */
export interface ToolCatalogItem {
  name: string;
  label: string;
  /** true 表示是否可用取决于供应商或 Host 扩展配置。 */
  conditional?: boolean;
}

export const TOOL_ITEMS: ToolCatalogItem[] = [
  { name: "read_file", label: "读取文件" },
  { name: "grep", label: "Grep 搜索" },
  { name: "glob", label: "Glob 匹配" },
  { name: "list_directory", label: "列出目录" },
  { name: "edit_file_diff", label: "编辑文件" },
  { name: "write_file", label: "写入文件" },
  { name: "web_search", label: "联网搜索", conditional: true },
  { name: "generate_image", label: "图片生成", conditional: true },
  { name: "inspect_image", label: "图片分析", conditional: true },
  { name: "pwsh", label: "PowerShell 终端", conditional: true },
  { name: "bash", label: "Bash 终端" },
];
