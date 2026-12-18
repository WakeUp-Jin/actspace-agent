import type {
  SourceAbortSignal,
  SourceConfigSchema,
  SourceHost,
  SourcePlugin,
  SourceTestInput,
  SourceTestResult,
  SpaceJsonValue,
} from "@actspace/shared";
import { Cron } from "croner";

export const configSchema: SourceConfigSchema = {
  account: [],
  filter: [
    {
      key: "mode",
      label: "定时方式",
      type: "select",
      required: true,
      options: [
        { value: "interval", label: "每隔多久" },
        { value: "daily", label: "每天" },
        { value: "weekly", label: "每周" },
        { value: "cron", label: "Cron" },
      ],
    },
    { key: "minutes", label: "间隔分钟（至少 1）", type: "number" },
    { key: "time", label: "时间 HH:mm", type: "text" },
    { key: "weekday", label: "星期（0 为周日）", type: "number" },
    { key: "cron", label: "五段 cron 表达式", type: "text" },
    { key: "timezone", label: "时区", type: "text", required: true, default: "Asia/Shanghai" },
    { key: "text", label: "触发时发的话", type: "multiline", required: true },
  ],
};

export function nextOccurrence(filter: Readonly<Record<string, SpaceJsonValue>>, now: number): number {
  if (typeof filter.timezone !== "string") throw new Error("请填写有效时区，例如 Asia/Shanghai。");
  try {
    new Intl.DateTimeFormat("en", { timeZone: filter.timezone });
  } catch {
    throw new Error("请填写有效时区，例如 Asia/Shanghai。");
  }
  if (filter.mode === "interval") {
    if (typeof filter.minutes !== "number" || !Number.isFinite(filter.minutes) || filter.minutes < 1)
      throw new Error("定时间隔至少为 1 分钟。");
    const next = now + filter.minutes * 60_000;
    if (!Number.isFinite(new Date(next).getTime())) throw new Error("定时间隔过长，请缩短间隔。");
    return next;
  }
  let pattern: string;
  if (filter.mode === "cron") {
    if (typeof filter.cron !== "string" || filter.cron.trim().split(/\s+/).length !== 5)
      throw new Error("请填写五段 cron 表达式。");
    pattern = filter.cron;
  } else {
    if (typeof filter.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(filter.time))
      throw new Error("时间请使用 HH:mm 格式。");
    const [hour, minute] = filter.time.split(":").map(Number);
    if (filter.mode !== "daily" && filter.mode !== "weekly") throw new Error("请选择定时方式。");
    if (
      filter.mode === "weekly" &&
      (typeof filter.weekday !== "number" ||
        !Number.isInteger(filter.weekday) ||
        filter.weekday < 0 ||
        filter.weekday > 6)
    )
      throw new Error("星期必须是 0 到 6。");
    pattern = `${minute} ${hour} * * ${filter.mode === "weekly" ? filter.weekday : "*"}`;
  }
  let next: Date | null;
  try {
    next = new Cron(pattern, { timezone: filter.timezone, paused: true }).nextRun(new Date(now));
  } catch {
    throw new Error("请检查五段 cron 表达式的格式和取值范围。");
  }
  if (!next) throw new Error("这个定时规则没有下一次时间，请修改。");
  return next.getTime();
}

function checkedNext(filter: SourceTestInput["filter"], now: number): number {
  if (typeof filter.text !== "string" || !filter.text.trim()) throw new Error("请填写触发时发的话。");
  return nextOccurrence(filter, now);
}

export class ScheduleSource implements SourcePlugin {
  readonly kind = "schedule" as const;
  readonly registered = true;
  readonly configSchema = configSchema;
  constructor(private readonly now: () => number = Date.now) {}
  async test(input: SourceTestInput): Promise<SourceTestResult> {
    try {
      const next = checkedNext(input.filter, this.now());
      const timeZone = String(input.filter.timezone);
      const local = new Date(next).toLocaleString("zh-CN", {
        timeZone, year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      });
      return { ok: true, message: `下次触发：${local}（${timeZone}）` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
  /** 每次检查只遍历当前订阅，与会话历史长度无关。 */
  async tick(host: SourceHost): Promise<void> {
    for (const sub of host.configuration().subscriptions) {
      try {
        const key = `schedule:${sub.id}`;
        const fingerprint = JSON.stringify(sub.filter);
        const saved = await host.state.get(key);
        const state = (saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {}) as Readonly<
          Record<string, SpaceJsonValue>
        >;
        const now = this.now();
        const following = checkedNext(sub.filter, now);
        const due =
          state.fingerprint === fingerprint && typeof state.next === "number"
            ? state.next
            : following;
        if (due <= now) {
          let pending = typeof state.pending === "number" ? state.pending : due;
          if (typeof state.pending !== "number") {
            if (sub.filter.mode === "interval") {
              const interval = Number(sub.filter.minutes) * 60_000;
              pending = due + Math.floor((now - due) / interval) * interval;
            } else {
              const [hour, minute] = String(sub.filter.time).split(":").map(Number);
              const pattern =
                sub.filter.mode === "cron"
                  ? String(sub.filter.cron)
                  : `${minute} ${hour} * * ${sub.filter.mode === "weekly" ? sub.filter.weekday : "*"}`;
              pending =
                new Cron(pattern, { timezone: String(sub.filter.timezone), paused: true })
                  .previousRuns(1, new Date(now + 1))[0]
                  ?.getTime() ?? due;
            }
            await host.state.set(key, { fingerprint, next: due, pending });
          }
          // Persist the selected catch-up before receiving: a retry keeps exactly the same id.
          await host.receive({
            id: `schedule:${sub.id}:${pending}`,
            subscriptionIds: [sub.id],
            conversation: sub.id,
            sender: { id: "schedule", human: false },
            addressed: true,
            at: new Date(pending).toISOString(),
            text: String(sub.filter.text),
          });
        }
        await host.state.set(key, { fingerprint, next: due <= now ? following : due });
        host.report({ state: "connected", subscriptionId: sub.id });
      } catch (error) {
        host.report({ state: "error", subscriptionId: sub.id, reason: String(error) });
      }
    }
  }
  async start(host: SourceHost, signal: SourceAbortSignal): Promise<void> {
    if (signal.aborted) return;
    let chain = Promise.resolve();
    const tick = () => {
      chain = chain.then(() => (signal.aborted ? undefined : this.tick(host)));
    };
    const unsubscribe = host.onConfigurationChange(tick);
    const timer = setInterval(tick, 30_000);
    tick();
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearInterval(timer);
        unsubscribe();
        signal.removeEventListener("abort", stop);
        resolve();
      };
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    await chain;
    host.report({ state: "stopped" });
  }
}
export type ScheduleSourceService = ScheduleSource;
export function createScheduleSource(): ScheduleSource {
  return new ScheduleSource();
}
