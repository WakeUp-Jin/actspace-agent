/**
 * 界面线程被占住的记录，给「复制快照」用（front-资源监控规范 §5.3）。
 *
 * 两种都由浏览器自己报上来，没有卡顿时这里不做任何事：
 * - 长任务：一段脚本占住界面线程 50 ms 以上。
 * - 慢交互：一次点击或按键，从按下到界面画出结果超过 100 ms。其中「等待」是事件排队等界面线程空出来的时间，
 *   界面线程自己在忙，或者整台机器太忙、界面进程没轮到时间片，都会让它变长。
 *   浏览器给一次点击报好几条（pointerdown、mouseup、click……），这里按交互编号并成一条；鼠标划过不算交互，不记。
 *
 * 每条记录写进固定大小的环，不随运行时间增长。
 */
export const JANK_WINDOW_MS = 120_000;
const CAPACITY = 256;
const SLOWEST_SHOWN = 8;

export type JankEntry = {
  readonly kind: "long-task" | "slow-event";
  /** 墙上时间，毫秒。 */
  readonly at: number;
  readonly durationMs: number;
  /** 慢交互是哪一种：点击、按键。 */
  readonly name?: string;
  /** 浏览器给这次交互的编号。同一次点击的几条事件编号相同。 */
  readonly interaction?: number;
  /** 慢交互里排队等界面线程的那一段。 */
  readonly waitedMs?: number;
};

export class JankRecord {
  private readonly entries: (JankEntry | undefined)[] = new Array<JankEntry | undefined>(CAPACITY).fill(undefined);
  private next = 0;

  add(entry: JankEntry): void {
    if (entry.interaction !== undefined) {
      const index = this.entries.findIndex(known => known?.interaction === entry.interaction);
      if (index >= 0) {
        if (entry.durationMs > (this.entries[index] as JankEntry).durationMs) this.entries[index] = entry;
        return;
      }
    }
    this.entries[this.next] = entry;
    this.next = (this.next + 1) % CAPACITY;
  }

  recent(now: number): JankEntry[] {
    return this.entries.filter((entry): entry is JankEntry => entry !== undefined && now - entry.at <= JANK_WINDOW_MS);
  }
}

function clock(at: number): string {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, "0")).join(":");
}

function duration(ms: number): string {
  return ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

/** 追加在资源快照后面的那一段。`supported` 为 false 表示这个环境报不了，写明而不是写成 0 次。 */
export function formatJank(entries: readonly JankEntry[], supported: boolean): string {
  if (!supported) return "\n界面卡顿（最近 2 分钟）  当前环境读不到\n";
  const tasks = entries.filter(entry => entry.kind === "long-task");
  const events = entries.filter(entry => entry.kind === "slow-event");
  const longest = (list: readonly JankEntry[]) => Math.max(0, ...list.map(entry => entry.durationMs));
  const atLeast = entries.length === CAPACITY ? "至少 " : "";
  const lines = [
    "",
    "界面卡顿（最近 2 分钟）",
    tasks.length > 0
      ? `  长任务（占住界面线程 50 ms 以上）  ${atLeast}${tasks.length} 次 · 最长 ${duration(longest(tasks))} · 合计 ${duration(tasks.reduce((total, entry) => total + entry.durationMs, 0))}`
      : "  长任务（占住界面线程 50 ms 以上）  0 次",
    events.length > 0
      ? `  慢交互（点击、按键到界面更新超过 100 ms）  ${atLeast}${events.length} 次 · 最慢 ${duration(longest(events))}`
      : "  慢交互（点击、按键到界面更新超过 100 ms）  0 次",
  ];
  for (const entry of [...entries].sort((a, b) => b.durationMs - a.durationMs).slice(0, SLOWEST_SHOWN)) {
    const what = entry.kind === "long-task" ? "长任务" : entry.name ?? "交互";
    const waited = entry.waitedMs !== undefined && entry.waitedMs >= 1 ? `（其中等待 ${duration(entry.waitedMs)}）` : "";
    lines.push(`  ${clock(entry.at)}  ${what}  ${duration(entry.durationMs)}${waited}`);
  }
  return `${lines.join("\n")}\n`;
}

type EventTiming = PerformanceEntry & { readonly processingStart?: number; readonly interactionId?: number };

function interactionName(eventName: string): string {
  return eventName.startsWith("key") ? "按键" : "点击";
}

const record = new JankRecord();
let supported = false;
let started = false;

/** 应用启动时调一次。浏览器不支持这两种记录时什么都不做。 */
export function startJankRecord(): void {
  if (started || typeof PerformanceObserver === "undefined") return;
  started = true;
  const types = PerformanceObserver.supportedEntryTypes ?? [];
  const origin = performance.timeOrigin;
  if (types.includes("longtask")) {
    supported = true;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record.add({ kind: "long-task", at: origin + entry.startTime, durationMs: entry.duration });
    }).observe({ type: "longtask", buffered: true });
  }
  if (types.includes("event")) {
    supported = true;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as EventTiming[]) {
        if (!entry.interactionId) continue;
        record.add({
          kind: "slow-event", at: origin + entry.startTime, durationMs: entry.duration, name: interactionName(entry.name), interaction: entry.interactionId,
          ...(entry.processingStart !== undefined ? { waitedMs: Math.max(0, entry.processingStart - entry.startTime) } : {}),
        });
      }
    }).observe({ type: "event", buffered: true });
  }
}

export function jankSnapshotText(now: number = Date.now()): string {
  return formatJank(record.recent(now), supported);
}
