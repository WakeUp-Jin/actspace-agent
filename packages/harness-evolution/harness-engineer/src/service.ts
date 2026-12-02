import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentApplicationContract } from "@actspace/agent-service";
import { readEvolutionSettings, updateEvolutionSettings } from "@actspace/harness-repo";
import type { PluginEdits } from "@actspace/plugin-manager";
import {
  homePath,
  type EvaluationEnvironment,
  type EvolutionDecision,
  type EvolutionEditDetail,
  type EvolutionEditSummary,
  type EvolutionOverview,
  type EvolutionRunNowResult,
  type EvolutionRunSession,
  type HarnessEvaluationService,
  type HarnessEvolutionChange,
  type HarnessEvolutionListener,
  type HarnessEvolutionService,
  type HarnessEvolutionSettings,
  type HarnessEvolutionSettingsPatch,
} from "@actspace/shared";
import type { InputSource } from "./sources.js";
import { resolveText } from "./texts.js";
import {
  nextOccurrence, readEvolutionState, writeEvolutionState,
  type EvolutionRunOutcome, type EvolutionRunRecord, type EvolutionRunTrigger, type EvolutionState,
} from "./state.js";

/** 调度插件用到的应用服务：创建带标记的会话、提交任务、看会话忙不忙。和命令行的一次性运行是同一条路。 */
export type EngineerApplication = Pick<
  AgentApplicationContract,
  "createMainSession" | "updateSessionPermissionMode" | "updateSessionMetadata" | "submitTask" | "taskCommand" | "isRunActive" | "abortRun" | "listBackgroundTasks" | "listSessions" | "isIdleForReconfigure" | "latestSessionEvent"
>;
/** 修改流程里 `harness.evolution` 要用的那几个方法（P2 的 `PluginEdits`）。 */
export type EvolutionEdits = Pick<PluginEdits, "decide" | "retry" | "abandon" | "evolutionEdits" | "evolutionEdit" | "evolutionHistory" | "subscribe">;

export type HarnessEvolutionDeps = {
  readonly getText?: import("@actspace/shared").ContextTextGetter;
  readonly dataRoot: string;
  /** 每次用到时才取：Host 里的服务不一定比本插件先挂载。 */
  readonly application: () => EngineerApplication | undefined;
  readonly edits: () => Promise<EvolutionEdits>;
  readonly evaluation: () => HarnessEvaluationService | undefined;
  /** 这次运行读的全部输入源，运行开始时取。 */
  readonly sources: () => readonly InputSource[];
  readonly contextSnapshot?: () => import("@actspace/shared").ContextTextsSnapshot;
  readonly now?: () => number;
  /** 检查定时的间隔，默认 30 秒。 */
  readonly tickMs?: number;
  /** 等会话空闲时的轮询间隔，默认 1 秒。 */
  readonly pollMs?: number;
  readonly newRunId?: () => string;
  readonly onError?: (error: unknown) => void;
};

const DEFAULT_TICK_MS = 30_000;
const DEFAULT_POLL_MS = 1000;
const QUIET_POLLS = 2;
const APP_EXIT = "应用退出";

type ActiveRun = { readonly runId: string; readonly controller: AbortController; done: Promise<void>; /** 上一次运行的开始时间，给会话清单标「新会话」。 */ readonly previousStartedAt?: string; sessionId?: string };

/** `harness.evolution`：调度（定时、补跑、手动、停止）、一次运行、和自进化页要的全部方法。 */
export class HarnessEvolution implements HarnessEvolutionService {
  readonly #deps: HarnessEvolutionDeps;
  readonly #now: () => number;
  readonly #listeners = new Set<HarnessEvolutionListener>();
  #state: EvolutionState = { schemaVersion: 1 };
  #write: Promise<void> = Promise.resolve();
  #active: ActiveRun | undefined;
  #edits: Promise<EvolutionEdits> | undefined;
  #stopEdits: (() => void) | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;
  #disposed = false;

  constructor(deps: HarnessEvolutionDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** 启动时的恢复；服务在 `open()` 返回之前就能被调用，所以每个读写状态的方法先等它。 */
  #ready: Promise<void> = Promise.resolve();

  /**
   * 启动：读状态，把运行中退出的那次记为失败，算好下次定时，接上修改流程（并让 P2 的流程在这个 Host 里先起来，
   * 处于评估中的修改才会在重启后重新评估），开始定时检查。
   */
  open(): Promise<void> {
    this.#ready = this.#recover();
    return this.#ready;
  }

  async #recover(): Promise<void> {
    this.#state = await readEvolutionState(this.#deps.dataRoot);
    const settings = await readEvolutionSettings(this.#deps.dataRoot);
    let state = this.#state;
    const interrupted = state.lastRun && state.lastRun.endedAt === undefined ? state.lastRun : undefined;
    if (interrupted) state = { ...state, lastRun: { ...interrupted, endedAt: new Date(this.#now()).toISOString(), outcome: "failed", error: APP_EXIT } };
    state = this.#reschedule(state, settings, "open");
    await this.#commit(state);
    void this.#connectEdits();
    this.#timer = setInterval(() => { void this.tick().catch((error) => this.#deps.onError?.(error)); }, this.#deps.tickMs ?? DEFAULT_TICK_MS);
    this.#timer.unref?.();
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#stopEdits?.();
    this.#stopEdits = undefined;
    const active = this.#active;
    // 应用退出不写结束状态：下次启动读到没有结束的记录，记为失败，原因是「应用退出」。
    active?.controller.abort();
    if (active) { const app = this.#deps.application(); try { if (active.sessionId) app?.abortRun(active.sessionId, "dispose"); } catch { /* Host 正在关 */ } await active.done.catch(() => undefined); }
    await this.#write.catch(() => undefined);
    this.#listeners.clear();
  }

  // ── 调度 ──

  /** 检查一次定时：到点了（或者错过了）、没有运行在跑、Harness 空闲，就开始一次运行。 */
  async tick(): Promise<void> {
    await this.#ready;
    if (this.#disposed || this.#ticking || this.#active) return;
    this.#ticking = true;
    try {
      const settings = await readEvolutionSettings(this.#deps.dataRoot);
      if (!settings.schedule.enabled) return;
      const state = this.#state;
      if (!state.nextRunAt) { await this.#commit(this.#reschedule(state, settings, "settings")); return; }
      if (this.#now() < Date.parse(state.nextRunAt)) return;
      const app = this.#deps.application();
      if (!app || !(await app.isIdleForReconfigure())) return;
      if (this.#active || this.#disposed) return;
      await this.#begin(state.missedSchedule ? "catch-up" : "scheduled", settings);
    } finally { this.#ticking = false; }
  }

  /** 按设置算 `nextRunAt` 和「错过」：`open` 时到点已过算错过；设置改了就从现在重算（马上生效）。 */
  #reschedule(state: EvolutionState, settings: HarnessEvolutionSettings, reason: "open" | "settings"): EvolutionState {
    const { nextRunAt: _next, missedSchedule: _missed, ...rest } = state;
    if (!settings.schedule.enabled) return rest;
    const now = this.#now();
    if (reason === "open" && state.nextRunAt) {
      const missed = state.missedSchedule === true || Date.parse(state.nextRunAt) <= now;
      return { ...rest, nextRunAt: state.nextRunAt, ...(missed ? { missedSchedule: true } : {}) };
    }
    return { ...rest, nextRunAt: new Date(nextOccurrence(settings.schedule.time, now)).toISOString() };
  }

  // ── 一次运行 ──

  async runNow(): Promise<EvolutionRunNowResult> {
    await this.#ready;
    if (this.#active) return { started: false, reason: "already-running", message: "Harness 工程师正在运行，要先停止才能重新开始。" };
    if (this.#disposed || !this.#deps.application()) return { started: false, reason: "not-ready", message: "Harness 还没有启动完成，稍后再试。" };
    return { started: true, runId: await this.#begin("manual") };
  }

  async stop(): Promise<void> {
    await this.#ready;
    const active = this.#active;
    if (!active) return;
    active.controller.abort();
    await active.done;
  }

  /** 同步占住「同一时间只有一次运行」，再写状态、启动。返回运行编号。 */
  async #begin(trigger: EvolutionRunTrigger, settings?: HarnessEvolutionSettings): Promise<string> {
    const runId = this.#deps.newRunId?.() ?? newRunId(this.#now());
    const controller = new AbortController();
    const previousStartedAt = this.#state.lastRun?.startedAt;
    const active: ActiveRun = { runId, controller, done: Promise.resolve(), ...(previousStartedAt ? { previousStartedAt } : {}) };
    this.#active = active;
    const record: EvolutionRunRecord = { runId, trigger, startedAt: new Date(this.#now()).toISOString() };
    try {
      let state: EvolutionState = { ...this.#state, lastRun: record };
      if (trigger !== "manual") state = this.#reschedule({ ...state, missedSchedule: false }, settings ?? await readEvolutionSettings(this.#deps.dataRoot), "settings");
      await this.#commit(state);
    } catch (error) { this.#active = undefined; throw error; }
    this.#emit({ kind: "run" });
    active.done = this.#execute(active, record, controller.signal).finally(() => { if (this.#active === active) this.#active = undefined; });
    return runId;
  }

  async #execute(active: ActiveRun, record: EvolutionRunRecord, signal: AbortSignal): Promise<void> {
    let outcome: EvolutionRunOutcome = "completed";
    let error: string | undefined;
    try {
      ({ outcome, error } = await this.#runEngineer(active, record, signal));
    } catch (cause) {
      outcome = signal.aborted ? "stopped" : "failed";
      if (outcome === "failed") { error = describe(cause); this.#deps.onError?.(cause); }
    }
    if (this.#disposed) return;
    const lastRun: EvolutionRunRecord = { ...(this.#state.lastRun?.runId === record.runId ? this.#state.lastRun : record), endedAt: new Date(this.#now()).toISOString(), outcome, ...(error ? { error } : {}) };
    try { await this.#commit({ ...this.#state, lastRun }); } catch (cause) { this.#deps.onError?.(cause); }
    this.#emit({ kind: "run" });
  }

  async #runEngineer(active: ActiveRun, record: EvolutionRunRecord, signal: AbortSignal): Promise<{ outcome: EvolutionRunOutcome; error?: string }> {
    const app = this.#deps.application();
    if (!app) throw new Error("Agent 应用服务还没有启动。");
    const { dataRoot } = this.#deps;
    const runDir = join(homePath(dataRoot, "harnessEvolutionRuns"), record.runId);
    await mkdir(runDir, { recursive: true });
    const index = await this.#writeOverviews({ runId: record.runId, runDir, dataRoot, signal, ...(active.previousStartedAt ? { previousRunStartedAt: active.previousStartedAt } : {}) }, record);
    if (signal.aborted) return { outcome: "stopped" };

    const snapshot = await app.createMainSession(undefined, runDir, "agent", undefined, { runId: record.runId });
    const sessionId = snapshot.sessionId;
    active.sessionId = sessionId;
    await this.#commit({ ...this.#state, lastRun: { ...(this.#state.lastRun ?? record), sessionId } });
    this.#emit({ kind: "run" });
    await app.updateSessionPermissionMode(sessionId, "full-access");
    await app.updateSessionMetadata(sessionId, { title: `Harness 工程师 ${formatLocal(this.#now())}` });
    if (signal.aborted) return { outcome: "stopped" };
    const receipt = await app.submitTask(sessionId, `${record.runId}-task`, firstTask(record, runDir, index, this.#deps.getText));
    return this.#waitForEnd(app, sessionId, receipt.task.taskId, signal);
  }

  /** 每个输入源写出自己的概览，再写一份 `overview.md` 总览。一个输入源出错不拦住整次运行，错误写进它自己的概览。 */
  async #writeOverviews(context: Parameters<InputSource["overview"]>[0], record: EvolutionRunRecord): Promise<string> {
    const sources = this.#deps.sources();
    const sections: string[] = [];
    for (const source of sources) {
      const file = join(context.runDir, `${source.id}.md`);
      let body: string;
      try { body = await source.overview(context); } catch (cause) { this.#deps.onError?.(cause); body = `概览生成失败：${describe(cause)}\n\n可以按读取方式自己读。`; }
      await writeFile(file, `# ${source.name}\n\n${body}\n`);
      sections.push(`## ${source.name}\n\n- 说明：${source.description}\n- 概览：\`${file}\`\n- 读取方式：${source.access}`);
    }
    const index = `# Harness 工程师运行概览\n\n- 运行编号：${record.runId}\n- 开始时间：${record.startedAt}\n- 启动方式：${TRIGGER_LABEL[record.trigger]}\n- 运行目录：\`${context.runDir}\`\n\n${sections.join("\n\n")}\n`;
    await writeFile(join(context.runDir, "overview.md"), index);
    return sections.length === 0 ? "（这次没有登记任何输入源。）" : sources.map((source) => `- ${source.name}：${source.description}（概览 \`${join(context.runDir, `${source.id}.md`)}\`）`).join("\n");
  }

  /** 等任务结束、没有别的任务排队、没有运行在跑、没有后台任务，连续几次都安静才算会话空闲。 */
  async #waitForEnd(app: EngineerApplication, sessionId: string, taskId: string, signal: AbortSignal): Promise<{ outcome: EvolutionRunOutcome; error?: string }> {
    const poll = this.#deps.pollMs ?? DEFAULT_POLL_MS;
    let quiet = 0;
    for (;;) {
      if (signal.aborted) { await this.#abortSession(app, sessionId, poll); return { outcome: "stopped" }; }
      const { snapshot } = await app.taskCommand({ op: "snapshot", sessionId });
      const busy = app.isRunActive(sessionId)
        || snapshot.runs.some((run) => run.state === "running")
        || snapshot.tasks.some((task) => task.state === "pending" || task.state === "claimed")
        || app.listBackgroundTasks(sessionId).some((task) => task.status === "running");
      quiet = busy ? 0 : quiet + 1;
      if (quiet >= QUIET_POLLS) {
        const task = snapshot.tasks.find((candidate) => candidate.taskId === taskId);
        if (!task) return { outcome: "failed", error: "任务记录丢失。" };
        if (task.state === "completed") return { outcome: "completed" };
        const run = snapshot.runs.find((candidate) => candidate.runId === task.runId);
        // 回合失败时运行的 `result` 是空的，真正的原因只记在会话日志最后一条 `turn/end` 上。
        return { outcome: "failed", error: runError(run?.result) ?? await turnFailure(app, sessionId) ?? (task.state === "failed" ? "运行失败。" : "运行被中断。") };
      }
      await sleep(poll, signal);
    }
  }

  async #abortSession(app: EngineerApplication, sessionId: string, poll: number): Promise<void> {
    app.abortRun(sessionId, "harness-evolution-stop");
    for (let waited = 0; waited < 10_000 && app.isRunActive(sessionId); waited += poll) await sleep(poll);
  }

  // ── 状态 ──

  async #commit(state: EvolutionState): Promise<void> {
    this.#state = state;
    const write = this.#write.then(() => writeEvolutionState(this.#deps.dataRoot, state));
    this.#write = write.catch(() => undefined);
    await write;
  }

  async overview(): Promise<EvolutionOverview> {
    await this.#ready;
    const last = this.#state.lastRun;
    const edits = await this.#listEdits();
    const settings = await readEvolutionSettings(this.#deps.dataRoot);
    return {
      state: this.#active ? "running" : !last ? "never-run" : last.outcome === "failed" ? "last-failed" : "idle",
      ...(last ? { lastRunAt: last.startedAt } : {}),
      ...(!this.#active && last?.outcome === "failed" && last.error ? { lastRunError: last.error } : {}),
      ...(settings.schedule.enabled && this.#state.nextRunAt ? { nextRunAt: this.#state.nextRunAt } : {}),
      ...contextUsage(this.#deps.contextSnapshot?.()),
      pendingReviewCount: edits.filter((edit) => edit.status === "pending-review").length,
      processingCount: edits.filter((edit) => edit.status !== "pending-review").length,
    };
  }

  async lastRunSession(): Promise<EvolutionRunSession | undefined> {
    await this.#ready;
    const last = this.#state.lastRun;
    const sessionId = this.#active?.sessionId ?? last?.sessionId;
    return sessionId ? { sessionId, running: this.#active !== undefined } : undefined;
  }

  // ── 修改：转给 P2 的 PluginEdits ──

  async listEdits(): Promise<readonly EvolutionEditSummary[]> { return (await this.#listEdits()).map(summary); }
  async #listEdits(): Promise<readonly EvolutionEditDetail[]> {
    try { return await (await this.#editsPort()).evolutionEdits(); } catch (error) { this.#deps.onError?.(error); return []; }
  }
  async getEdit(id: string): Promise<EvolutionEditDetail | undefined> { return (await this.#editsPort()).evolutionEdit(id); }
  async decide(id: string, decision: EvolutionDecision, reason?: string) { return (await this.#editsPort()).decide(id, decision, reason); }
  async retry(id: string) { return (await this.#editsPort()).retry(id); }
  async abandon(id: string): Promise<void> { await (await this.#editsPort()).abandon(id); }
  async history() {
    try { return await (await this.#editsPort()).evolutionHistory(); } catch (error) { this.#deps.onError?.(error); return []; }
  }

  #editsPort(): Promise<EvolutionEdits> { return this.#edits ??= this.#deps.edits(); }

  /** 初始化时拿一次 `PluginEdits`，并把被动修改的状态变化推出去。拿不到（固定 Harness 的运行）时页面上没有修改，修改类方法抛错。 */
  async #connectEdits(): Promise<void> {
    try {
      const edits = await this.#editsPort();
      if (this.#disposed) return;
      this.#stopEdits = edits.subscribe((change) => { if (change.passive) this.#emit({ kind: "edit", editId: change.name }); });
    } catch (error) { this.#edits = undefined; this.#deps.onError?.(error); }
  }

  // ── 设置、环境 ──

  getSettings(): Promise<HarnessEvolutionSettings> { return readEvolutionSettings(this.#deps.dataRoot); }
  async setSettings(patch: HarnessEvolutionSettingsPatch): Promise<HarnessEvolutionSettings> {
    await this.#ready;
    const settings = await updateEvolutionSettings(this.#deps.dataRoot, patch);
    if (patch.schedule) await this.#commit(this.#reschedule(this.#state, settings, "settings"));
    this.#emit({ kind: "settings" });
    return settings;
  }
  async checkEnvironment(): Promise<EvaluationEnvironment> {
    const evaluation = this.#deps.evaluation();
    if (!evaluation) return { available: false, checks: [] };
    return evaluation.checkEnvironment();
  }

  subscribe(listener: HarnessEvolutionListener): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
  #emit(change: HarnessEvolutionChange): void {
    for (const listener of [...this.#listeners]) {
      try { listener(change); } catch (error) { this.#deps.onError?.(error); }
    }
  }
}

const TRIGGER_LABEL: Record<EvolutionRunTrigger, string> = { manual: "手动运行", scheduled: "定时运行", "catch-up": "错过的定时，补跑" };

function contextUsage(snapshot: import("@actspace/shared").ContextTextsSnapshot | undefined) {
  return snapshot ? { resident: snapshot.resident, contextWarnings: snapshot.warnings } : {};
}

function summary(edit: EvolutionEditDetail): EvolutionEditSummary {
  return { id: edit.id, title: edit.title, status: edit.status, ...(edit.kinds ? { kinds: edit.kinds } : {}), ...(edit.reason ? { reason: edit.reason } : {}), ...(edit.statusNote ? { statusNote: edit.statusNote } : {}), ...(edit.effective ? { effective: edit.effective } : {}) };
}

function firstTask(record: EvolutionRunRecord, runDir: string, sources: string, getText?: import("@actspace/shared").ContextTextGetter): string {
  return resolveText("message/harness-engineer/first-task", { runId: record.runId, triggerLabel: TRIGGER_LABEL[record.trigger], runDir, overviewPath: join(runDir, "overview.md"), sources }, getText);
}

function newRunId(nowMs: number): string {
  const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${stamp}-${randomBytes(2).toString("hex")}`;
}
function formatLocal(nowMs: number): string {
  const date = new Date(nowMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function describe(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function runError(result: unknown): string | undefined {
  if (typeof result === "string" && result !== "") return result;
  if (typeof result !== "object" || result === null) return undefined;
  const { error, message } = result as { error?: unknown; message?: unknown };
  for (const value of [error, message]) {
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "object" && value !== null && typeof (value as { message?: unknown }).message === "string") return (value as { message: string }).message;
  }
  return undefined;
}
/** 会话最后一个回合因失败结束时，它写下的原因；读不到或不是失败就返回 `undefined`（原因只是附带的说明，读不到不拦住收尾）。 */
async function turnFailure(app: EngineerApplication, sessionId: string): Promise<string | undefined> {
  try {
    const data = (await app.latestSessionEvent(sessionId, "turn/end"))?.data as { reason?: unknown; failure?: { message?: unknown } } | undefined;
    const message = data?.reason === "failed" ? data.failure?.message : undefined;
    return typeof message === "string" && message !== "" ? message : undefined;
  } catch { return undefined; }
}
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); }
    signal?.addEventListener("abort", done, { once: true });
  });
}
