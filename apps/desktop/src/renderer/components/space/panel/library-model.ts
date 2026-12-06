// 库面板的纯函数：日期。
// 包 A 只把数据契约换成交付记录；一行一个文件、「谁 · 时间」的写法由包 B 按 demo 乙重做，这里只留日期函数。

/** 「今天」「昨天」「12月4日」「2025年12月4日」。 */
export function libraryDate(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now);
  const dayOf = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diffDays = Math.round((dayOf(today) - dayOf(date)) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === today.getFullYear() ? md : `${date.getFullYear()}年${md}`;
}
