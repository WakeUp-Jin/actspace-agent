import { formatRelativeTimeZh } from "../../sidebar/sidebar-view";

/** 「1 小时前」「刚刚」：沿用左栏的相对时间写法，补上「前」。 */
export function agoText(timestamp: string, now: number = Date.now()): string {
  const text = formatRelativeTimeZh(timestamp, now);
  if (!text) return "";
  return text === "刚刚" ? text : `${text}前`;
}

/** 名册搜索：名字或说明里含关键字（不分大小写）。 */
export function matchesRosterQuery(agent: { readonly name: string; readonly description: string }, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${agent.name}\n${agent.description}`.toLowerCase().includes(needle);
}
