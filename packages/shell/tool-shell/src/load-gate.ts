/**
 * 重命令按负载排队。
 *
 * 几个 Agent 同时跑测试、构建时，每一条都按整机的核数开进程，叠在一起会把内存挤满、开始换页，这时降优先级也救不了界面。
 * 这里只管一件事：**新的重命令**在机器没有余量、且已经有重命令正在干活的时候，等一等再启动。
 * 没有别的重命令在干活时，不管机器多忙都直接启动：你自己开的程序占着机器，不该让 Agent 的命令一直等。
 *
 * - 「重」不按命令文本猜：看同一类命令上一次跑的时候，它的整棵进程树实际用了多少 CPU 和内存（`CommandUsage`）。
 *   没见过的命令、量出来不重的命令，直接启动，不排队。
 * - 有余量就并行：空闲的核和可用内存都放得下这条命令上一次的用量，就直接启动。
 *   上一次把所有核都用满的命令（比如按核数开进程的测试）放不下第二条，实际就是一条一条跑。
 * - 排队有上限（`MAX_WAIT_MS`），到点照常启动；先到的先启动。
 * - 量不出进程树开销的平台（没有 `ps`）上，没有命令会被认定为重，这个门不起作用。
 *
 * 这个文件只有判断逻辑，时间、采样、机器负载都从外面传进来（见 `machine-load.ts`）。
 */

/** 一棵进程树的开销：占了几个核、多少常驻内存。 */
export type CommandUsage = { readonly cpuCores: number; readonly rssBytes: number };

/** 整机还剩多少。量不出来的项是 `null`，不参与判断。 */
export type MachineLoad = { readonly idleCores: number | null; readonly availableBytes: number | null };

export type LoadGateHost = {
  readonly now: () => number;
  /** 每个根进程连同它的子孙加起来的开销；平台量不了返回 `null`。 */
  readonly sample: (rootPids: readonly number[]) => Promise<ReadonlyMap<number, CommandUsage> | null>;
  readonly machine: () => Promise<MachineLoad>;
  readonly totalBytes: number;
};

/**
 * 一次放行。拿到之后一定要调 `started` 或 `abandoned`：重命令放行时占了一个位置，
 * 不还回去的话后面的重命令每条都要等到点。
 */
export type Admission = {
  readonly waitedMs: number;
  /** 进程起来了。返回的函数在进程结束时调用。 */
  readonly started: (pid: number) => () => void;
  /** 放行了但没能启动（沙箱准备失败、被取消），或者拿不到进程号。 */
  readonly abandoned: () => void;
};

const GIB = 1024 ** 3;
/** 进程树用到这么多就算重。 */
export const HEAVY_CPU_CORES = 2;
export const HEAVY_RSS_BYTES = GIB;
/**
 * 一条重命令算「正在干活」：刚启动这么久以内（进程还没铺开，量出来的数偏小），或者现在用着 `ACTIVE_CPU_CORES` 个核以上。
 * 阈值比认定重的那条线低：几条重命令互相抢核时，每条量出来都不到 `HEAVY_CPU_CORES`。
 * 构建完就闲下来的开发服务器不算，后面的重命令不用等它。
 */
export const RAMP_UP_MS = 30_000;
export const ACTIVE_CPU_CORES = 1;
/** 有命令在跑或在排队时，隔这么久量一次。 */
export const SAMPLE_INTERVAL_MS = 3_000;
/** 最多等这么久，到点照常启动。 */
export const MAX_WAIT_MS = 120_000;
/** 启动一条重命令后至少给整机留这么多内存：1 GiB 和总内存的十分之一里大的那个。 */
export function memoryReserveBytes(totalBytes: number): number { return Math.max(GIB, totalBytes / 10); }
const MAX_PROFILES = 200;

export function isHeavy(usage: CommandUsage | undefined): boolean {
  return usage !== undefined && (usage.cpuCores >= HEAVY_CPU_CORES || usage.rssBytes >= HEAVY_RSS_BYTES);
}

/**
 * 命令属于哪一类：去掉开头的 `cd … &&` 和环境变量赋值，取前四个词。
 * `pnpm --filter @actspace/desktop test` 和 `pnpm --filter @actspace/shared test` 是两类；同一条命令换了工作树还是同一类。
 */
export function commandKind(command: string): string {
  let text = command.trim();
  for (;;) {
    const prefix = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/.exec(text) ?? /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/.exec(text);
    if (!prefix) break;
    text = text.slice(prefix[0].length);
  }
  return text.split(/\s+/).slice(0, 4).join(" ").slice(0, 160);
}

type Running = { readonly kind: string; readonly predicted: CommandUsage | undefined; readonly since: number; measured: CommandUsage | undefined };
type Waiting = { readonly predicted: CommandUsage; readonly since: number; readonly start: () => void };

export class LoadGate {
  readonly #profiles = new Map<string, CommandUsage>();
  readonly #running = new Map<number, Running>();
  /** 已经放行、还没拿到进程号的重命令：算进「在跑」，免得同一刻放行好几条。 */
  #starting = 0;
  readonly #queue: Waiting[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ticking = false;

  constructor(private readonly host: LoadGateHost) {}

  /** 这条命令可以启动时返回。没见过、量出来不重的命令立即返回。取消时以 `signal.reason` 拒绝。 */
  async admit(command: string, signal?: AbortSignal): Promise<Admission> {
    const kind = commandKind(command);
    const predicted = this.#profiles.get(kind);
    if (predicted === undefined || !isHeavy(predicted)) return this.#admission(kind, undefined, 0);
    if (this.#queue.length === 0 && !this.#heavyRunning()) { this.#starting += 1; return this.#admission(kind, predicted, 0); }
    const since = this.host.now();
    await new Promise<void>((resolve, reject) => {
      const entry: Waiting = { predicted, since, start: () => { signal?.removeEventListener("abort", abort); resolve(); } };
      const abort = () => {
        const index = this.#queue.indexOf(entry);
        if (index >= 0) this.#queue.splice(index, 1);
        reject(signal?.reason instanceof Error ? signal.reason : new Error("Cancelled while waiting to start."));
      };
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener("abort", abort, { once: true });
      this.#queue.push(entry);
      this.#schedule(0);
    });
    return this.#admission(kind, predicted, this.host.now() - since);
  }

  /** `heavy` 有值表示这次放行占了一个「正在启动」的位置，`started` 或 `abandoned` 各只还一次。 */
  #admission(kind: string, heavy: CommandUsage | undefined, waitedMs: number): Admission {
    let holding = heavy !== undefined;
    const giveBack = () => {
      if (!holding) return;
      holding = false;
      this.#starting -= 1;
    };
    return {
      waitedMs,
      started: (pid) => {
        giveBack();
        this.#running.set(pid, { kind, predicted: heavy, since: this.host.now(), measured: undefined });
        this.#schedule(SAMPLE_INTERVAL_MS);
        return () => {
          if (this.#running.delete(pid)) this.#schedule(0);
        };
      },
      abandoned: () => {
        if (!holding) return;
        giveBack();
        this.#schedule(0);
      },
    };
  }

  /** 测试和排障用。 */
  state(): { readonly running: number; readonly waiting: number; readonly profiles: ReadonlyMap<string, CommandUsage> } {
    return { running: this.#running.size, waiting: this.#queue.length, profiles: this.#profiles };
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const entry of this.#queue.splice(0)) entry.start();
  }

  #heavyRunning(): boolean {
    if (this.#starting > 0) return true;
    const now = this.host.now();
    for (const entry of this.#running.values()) {
      if (!isHeavy(this.#profiles.get(entry.kind))) continue;
      if (now - entry.since < RAMP_UP_MS || (entry.measured?.cpuCores ?? 0) >= ACTIVE_CPU_CORES) return true;
    }
    return false;
  }

  /** 刚放行、还没涨到上一次用量的那部分：放行下一条之前先扣掉。过了 `RAMP_UP_MS` 就以量到的为准。 */
  #reserved(): CommandUsage {
    const now = this.host.now();
    let cpuCores = 0;
    let rssBytes = 0;
    for (const entry of this.#running.values()) {
      if (!entry.predicted || now - entry.since >= RAMP_UP_MS) continue;
      cpuCores += Math.max(0, entry.predicted.cpuCores - (entry.measured?.cpuCores ?? 0));
      rssBytes += Math.max(0, entry.predicted.rssBytes - (entry.measured?.rssBytes ?? 0));
    }
    return { cpuCores, rssBytes };
  }

  #schedule(delayMs: number): void {
    if (this.#ticking) return;
    if (this.#timer !== undefined) {
      if (delayMs > 0) return;
      clearTimeout(this.#timer);
    }
    this.#timer = setTimeout(() => { this.#timer = undefined; void this.#tick(); }, delayMs);
    // 只剩这个定时器时不拦着进程退出。
    (this.#timer as { unref?: () => void }).unref?.();
  }

  async #tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#measure();
      await this.#release();
    } catch {
      // 量不出来就当没有余量信息：排着的按最长等待时间放行。
      this.#releaseExpired();
    } finally {
      this.#ticking = false;
      if (this.#running.size > 0 || this.#queue.length > 0) this.#schedule(SAMPLE_INTERVAL_MS);
    }
  }

  async #measure(): Promise<void> {
    if (this.#running.size === 0) return;
    const usage = await this.host.sample([...this.#running.keys()]);
    if (!usage) return;
    for (const [pid, entry] of this.#running) {
      const now = usage.get(pid);
      if (!now) continue;
      entry.measured = now;
      const known = this.#profiles.get(entry.kind);
      const peak = { cpuCores: Math.max(known?.cpuCores ?? 0, now.cpuCores), rssBytes: Math.max(known?.rssBytes ?? 0, now.rssBytes) };
      this.#profiles.delete(entry.kind);
      this.#profiles.set(entry.kind, peak);
    }
    while (this.#profiles.size > MAX_PROFILES) this.#profiles.delete(this.#profiles.keys().next().value as string);
  }

  #releaseExpired(): void {
    const now = this.host.now();
    while (this.#queue[0] && now - this.#queue[0].since >= MAX_WAIT_MS) this.#start();
  }

  async #release(): Promise<void> {
    this.#releaseExpired();
    const head = this.#queue[0];
    if (!head) return;
    if (!this.#heavyRunning()) { this.#start(); return; }
    const machine = await this.host.machine();
    // 量的这会儿队头可能已经取消了。
    if (this.#queue[0] !== head) return;
    const reserved = this.#reserved();
    const cpuOk = machine.idleCores === null || machine.idleCores - reserved.cpuCores >= head.predicted.cpuCores;
    const memoryOk = machine.availableBytes === null
      || machine.availableBytes - reserved.rssBytes >= head.predicted.rssBytes + memoryReserveBytes(this.host.totalBytes);
    // 两项都量不出来就没法判断有没有余量：按「没有」算，等在跑的重命令结束或者等到点。
    const known = machine.idleCores !== null || machine.availableBytes !== null;
    if (known && cpuOk && memoryOk) this.#start();
  }

  #start(): void {
    const entry = this.#queue.shift();
    if (!entry) return;
    this.#starting += 1;
    entry.start();
  }
}
