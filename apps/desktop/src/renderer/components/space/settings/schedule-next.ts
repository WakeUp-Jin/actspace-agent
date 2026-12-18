/**
 * 定时来源的「下一次：今天 09:00」（规范 11.1）。只在界面里实时算一个提示，真正的调度在后端（croner）。
 * 做法：把「现在」换成所选时区的墙上时间（当作 UTC 毫秒的「假时间」），所有计算在假时间里做，夏令时的跳变不处理。
 */

export type ScheduleDraft = {
  readonly mode: string;
  readonly minutes: string;
  readonly time: string;
  readonly weekday: string;
  readonly cron: string;
  readonly timezone: string;
};

export type NextRun = { readonly ok: true; readonly text: string } | { readonly ok: false };
const BAD: NextRun = { ok: false };
const DAY = 86_400_000;
const MINUTE = 60_000;

function localAsUtc(now: number, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(now));
    const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    return Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour") % 24, pick("minute"), pick("second"));
  } catch {
    return null;
  }
}

const two = (n: number) => String(n).padStart(2, "0");

function describe(target: number, fakeNow: number): string {
  const date = new Date(target);
  const clock = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
  const days = Math.floor(target / DAY) - Math.floor(fakeNow / DAY);
  if (days === 0) return `今天 ${clock}`;
  if (days === 1) return `明天 ${clock}`;
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 ${clock}`;
}

function parseClock(text: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/** 一段 cron 字段 → 允许的数值集合；写法不认识返回 null。 */
function parseCronField(text: string, min: number, max: number): Set<number> | null {
  const allowed = new Set<number>();
  for (const piece of text.split(",")) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(piece);
    if (!match) return null;
    const step = match[2] === undefined ? 1 : Number(match[2]);
    if (step < 1) return null;
    let from = min;
    let to = max;
    if (match[1] !== "*") {
      const [a, b] = match[1].split("-");
      from = Number(a);
      to = b === undefined ? (match[2] === undefined ? from : max) : Number(b);
    }
    if (from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) allowed.add(value);
  }
  return allowed;
}

function nextCron(expression: string, fakeNow: number): number | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const days = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const weekdaysRaw = parseCronField(fields[4], 0, 7);
  if (!minutes || !hours || !days || !months || !weekdaysRaw) return null;
  const weekdays = new Set([...weekdaysRaw].map((day) => day % 7));
  const domRestricted = fields[2] !== "*" && !fields[2].startsWith("*/");
  const dowRestricted = fields[4] !== "*" && !fields[4].startsWith("*/");
  const startDay = Math.floor(fakeNow / DAY) * DAY;
  for (let offset = 0; offset < 366 * 4 + 1; offset += 1) {
    const dayStart = startDay + offset * DAY;
    const date = new Date(dayStart);
    if (!months.has(date.getUTCMonth() + 1)) continue;
    const domOk = days.has(date.getUTCDate());
    const dowOk = weekdays.has(date.getUTCDay());
    const dayOk = domRestricted && dowRestricted ? domOk || dowOk : domRestricted ? domOk : dowRestricted ? dowOk : true;
    if (!dayOk) continue;
    for (let hour = 0; hour < 24; hour += 1) {
      if (!hours.has(hour)) continue;
      for (let minute = 0; minute < 60; minute += 1) {
        if (!minutes.has(minute)) continue;
        const candidate = dayStart + hour * 3_600_000 + minute * MINUTE;
        if (candidate > fakeNow) return candidate;
      }
    }
  }
  return null;
}

export function nextRun(draft: ScheduleDraft, now: number = Date.now()): NextRun {
  const fakeNow = localAsUtc(now, draft.timezone.trim());
  if (fakeNow === null) return BAD;
  const today = Math.floor(fakeNow / DAY) * DAY;
  let target: number | null = null;
  if (draft.mode === "interval") {
    const minutes = Number(draft.minutes);
    if (!draft.minutes.trim() || !Number.isInteger(minutes) || minutes < 1) return BAD;
    target = fakeNow + minutes * MINUTE;
  } else if (draft.mode === "daily" || draft.mode === "weekly") {
    const clock = parseClock(draft.time);
    if (!clock) return BAD;
    const weekday = Number(draft.weekday);
    if (draft.mode === "weekly" && (!draft.weekday.trim() || !Number.isInteger(weekday) || weekday < 0 || weekday > 6)) return BAD;
    for (let offset = 0; offset <= 7; offset += 1) {
      const candidate = today + offset * DAY + clock.hour * 3_600_000 + clock.minute * MINUTE;
      if (candidate <= fakeNow) continue;
      if (draft.mode === "weekly" && new Date(candidate).getUTCDay() !== weekday) continue;
      target = candidate;
      break;
    }
  } else if (draft.mode === "cron") {
    target = nextCron(draft.cron, fakeNow);
  }
  if (target === null || !Number.isFinite(new Date(target).getTime())) return BAD;
  return { ok: true, text: `下一次：${describe(target, fakeNow)}` };
}
