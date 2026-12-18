import type { EvaluationCloudProvider, EvaluationEnvironmentStatus, EvaluationHarborInstallInput, EvaluationHarborInstallResult, EvaluationProviderConnectInput, EvaluationProviderResult } from "./harness-evaluation";
import type { HarnessEvolutionSettings, HarnessEvolutionSettingsPatch } from "./harness-evolution-settings";
import type { PluginEditReview } from "./runtime-v2/permission";
import type { ContextResidentUsage, ContextTextWarning } from "./context-texts";

/**
 * `harness.evolution` 服务的共享契约：自进化页要看的数据和能做的操作（V2-03 §4）。
 * 服务由调度插件（`@actspace/harness-engineer`）提供，桌面端经 `window.actspace.harnessEvolution.*` 转到它。
 * 只有类型、常量和校验，没有 Node 依赖。服务键（`serviceKey`）由提供和使用它的包自己建，这里只给 id。
 */

export const HARNESS_EVOLUTION_SERVICE_ID = "harness.evolution" as const;

/**
 * 会话头上的 Harness 工程师标记（`SessionHeaderV1.harnessEngineer`，和 `lineage` 并列，可选）：
 * 有它的会话是某一次运行里 Harness 工程师自己的会话，不进会话列表、不进会话清单，统计里单独归一类（`harness-engineer`）。
 */
export type HarnessEngineerSessionMarker = {
  /** 这次运行的编号，同 `EditRecord.trigger.runId`。 */
  readonly runId: string;
};

/**
 * 工程师会话文件头里的 `runId` 只放一个字符串，所以改进某个 Agent 的那一次，在编号后面接 `@<agentId>`；
 * 底座（普通会话）的那一次就是原来的编号。`plugin_edit_*` 据此知道这条工程师会话改的是谁。
 */
export function engineerRunId(runId: string, agentId?: string): string {
  return agentId === undefined || agentId === "main" ? runId : `${runId}@${agentId}`;
}
export function parseEngineerRunId(marker: string): { readonly runId: string; readonly agentId?: string } {
  const at = marker.indexOf("@");
  return at < 0 ? { runId: marker } : { runId: marker.slice(0, at), agentId: marker.slice(at + 1) };
}

/** 拒绝理由的最大字数。 */
export const EVOLUTION_DECISION_REASON_MAX_CHARS = 500;

/** 生效时机，和 `harness-repo` 的 `EffectiveTiming` 同一组值：下一步、等空闲、等重启。 */
export type EvolutionEffectiveTiming = "next-step" | "idle" | "restart";

/** Harness 工程师现在的状态（V2-03 §3.2）。 */
export type EvolutionRunState = "never-run" | "idle" | "running" | "last-failed";

/** Inferred by the Host from changed context files and plugin manifests. Multiple kinds may apply. */
export type EvolutionChangeKind = "context" | "tool-plugin" | "auxiliary-plugin";

export type EvolutionOverview = {
  readonly state: EvolutionRunState;
  /** 上次（或当前这次）运行的开始时间，ISO；从没运行过时没有。 */
  readonly lastRunAt?: string;
  /** 上次运行失败的原因（`state` 是 `last-failed` 时才有），运行卡片下面显示它。 */
  readonly lastRunError?: string;
  /** 下次定时运行的时间，ISO；定时关闭时没有。 */
  readonly nextRunAt?: string;
  /** 待审核的数量，左侧入口显示它。 */
  readonly pendingReviewCount: number;
  /** 「还有 N 个在处理中」的 N：评估中、已批准排队、需要更新、生效失败。 */
  readonly processingCount: number;
  /** Absent on older Hosts. Units are characters, not tokens. */
  readonly resident?: ContextResidentUsage;
  readonly contextWarnings?: readonly ContextTextWarning[];
};

/**
 * 页面上一个修改所处的位置：
 * - `evaluating`：评估中；
 * - `pending-review`：待审核，用户来决定；
 * - `approved`：已批准，排队或等空闲、等重启生效（`effective` 写明时机）；
 * - `needs-update`：需要更新，试合冲突或检查不过，`statusNote` 写原因；
 * - `failed`：生效失败，`statusNote` 写原因，可以重试。
 * 编辑中（Harness 工程师还在改）不出现在页面上；已生效、已归档的进历史。
 */
export type EvolutionEditStatus = "evaluating" | "pending-review" | "approved" | "needs-update" | "failed";

/** 列表上的一行：标题（修改的「目的」）、一句原因、状态。 */
export type EvolutionEditSummary = {
  /** 修改的名字（`EditRecord.name`），在整个仓库里唯一。 */
  readonly id: string;
  /** 改的是哪个 Agent 的 harness（V1-02 §6）。底座的修改没有这一项。 */
  readonly agentId?: string;
  /** 这个 Agent 的名字；还没建出来的新 Agent（普通会话长出来的）没有，批准时由用户给。 */
  readonly agentName?: string;
  /** 批准它会长出一个新的全局 Agent（普通会话的历史得出的改进）：页面在批准时要问名字。 */
  readonly createsAgent?: boolean;
  readonly title: string;
  /** 标题下面那一句原因，`PluginEditReview.reason`；还没有审阅内容（评估中）时没有。 */
  readonly reason?: string;
  readonly status: EvolutionEditStatus;
  /** 需要更新的原因、生效失败的原因；没有就不写。 */
  readonly statusNote?: string;
  /** `approved` 时，生效时机；还没排到时可能还不知道。 */
  readonly effective?: EvolutionEffectiveTiming;
  readonly kinds?: readonly EvolutionChangeKind[];
};

export type EvolutionEditDetail = EvolutionEditSummary & {
  /** 所属的那次运行的编号。 */
  readonly runId?: string;
  /** 审阅内容，含依据（`evidence`）和评估结果（`evaluation`）；评估中还没有。 */
  readonly review?: PluginEditReview;
};

export type EvolutionDecision = "approve" | "reject";

/** 桥接层 `harnessEvolution.decide` 的入参，对应 `HarnessEvolutionService.decide(id, decision, reason?)`。 */
export type EvolutionDecideInput = { readonly id: string; readonly decision: EvolutionDecision; readonly reason?: string; /** 批准一个会长出新 Agent 的修改时，新 Agent 的名字。 */ readonly agentName?: string };

/** `listEdits` 和 `history` 可选的筛选：只看某个 Agent 的（`main` 是底座）。 */
export type EvolutionAgentFilter = { readonly agentId?: string };

/** `decide` 和 `retry` 的结果：生效三步里哪一步停了，页面据此写那一行的结果。 */
export type EvolutionApplyResult =
  | { readonly outcome: "approved"; readonly effective: EvolutionEffectiveTiming; /** 已经生效（下一步生效、并且已经落地）。 */ readonly applied: boolean }
  | { readonly outcome: "rejected" }
  | { readonly outcome: "needs-update"; readonly message: string }
  | { readonly outcome: "failed"; readonly message: string };

/** 历史一行的结果：已生效、已拒绝、已放弃。 */
export type EvolutionHistoryResult = "applied" | "rejected" | "abandoned";

export type EvolutionHistorySource =
  | {
      readonly kind: "user";
      readonly sessionId?: string;
      readonly sessionTitle?: string;
      /** 用户在审批卡中填写的拒绝理由。 */
      readonly userReason?: string;
      /** 普通会话里放弃修改时填写的原因。 */
      readonly abandonedReason?: string;
    }
  | {
      readonly kind: "harness-engineer";
      /** 用户拒绝时填的理由。 */
      readonly userReason?: string;
      /** 工程师放弃时填写的原因。 */
      readonly abandonedReason?: string;
    };

export type EvolutionHistoryEntry = {
  /** 上线提交号或完整归档引用。 */
  readonly ref: string;
  readonly id: string;
  /** 改的是哪个 Agent 的 harness；底座的没有这一项。 */
  readonly agentId?: string;
  readonly title: string;
  /** 结果发生的时间，ISO；历史按它倒序、按天分组。 */
  readonly at: string;
  readonly result: EvolutionHistoryResult;
  readonly source: EvolutionHistorySource;
  readonly kinds?: readonly EvolutionChangeKind[];
  readonly rationale?: string;
  /** Commit's human-readable evaluation/replay summary. */
  readonly evaluation?: string;
};

export type EvolutionRunNowResult =
  | { readonly started: true; readonly runId: string }
  | { readonly started: false; readonly reason: "already-running" | "not-ready"; readonly message: string };

/** 「查看上次运行的轨迹」要打开的会话；没运行过时 `lastRunSession()` 返回 `undefined`。 */
export type EvolutionRunSession = { readonly sessionId: string; readonly running: boolean };

/** 状态变了的通知：页面收到后重新拉 `overview()` 和 `listEdits()`，设置变了就重新拉 `getSettings()`。 */
export type HarnessEvolutionChange = {
  readonly kind: "run" | "edit" | "settings";
  /** `kind` 是 `edit` 时，变的是哪一个修改。 */
  readonly editId?: string;
};

export type HarnessEvolutionListener = (change: HarnessEvolutionChange) => void;

export interface HarnessEvolutionService {
  /** 概览。带 `filter` 时，待审核数和处理中数只数这个 Agent 的修改；其余字段（运行状态、下次运行时间）不受影响。 */
  overview(filter?: EvolutionAgentFilter): Promise<EvolutionOverview>;
  /** 所有被动修改，不含已生效和已归档的，也不含编辑中的。待审核在前，处理中在后。 */
  listEdits(filter?: EvolutionAgentFilter): Promise<readonly EvolutionEditSummary[]>;
  /** 没有这个修改（已处理、已归档）时返回 `undefined`。 */
  getEdit(id: string): Promise<EvolutionEditDetail | undefined>;
  /** 待审核的修改可以批准或拒绝。需要更新和生效失败的修改也可以拒绝，理由选填。 */
  decide(id: string, decision: EvolutionDecision, reason?: string, agentName?: string): Promise<EvolutionApplyResult>;
  /** 生效失败后重新执行生效那一步。 */
  retry(id: string): Promise<EvolutionApplyResult>;
  /** 全部历史，主动和被动都有，最新的在前。 */
  history(filter?: EvolutionAgentFilter): Promise<readonly EvolutionHistoryEntry[]>;
  runNow(): Promise<EvolutionRunNowResult>;
  stop(): Promise<void>;
  lastRunSession(): Promise<EvolutionRunSession | undefined>;
  getSettings(): Promise<HarnessEvolutionSettings>;
  /** 合并写入，返回写入后的完整设置。不合法的 patch 抛错（见 `evolutionSettingsPatchProblem`）。 */
  setSettings(patch: HarnessEvolutionSettingsPatch): Promise<HarnessEvolutionSettings>;
  checkEnvironment(): Promise<EvaluationEnvironmentStatus>;
  /** 开始安装应用自己的 Harbor，立刻返回，不等装完；进度看 `checkEnvironment` 里的 `harbor`。 */
  installHarbor(input: EvaluationHarborInstallInput): Promise<EvaluationHarborInstallResult>;
  /** 验证并保存这一家的登录信息。第一次连上时把评估环境设成这一家。 */
  connectEvaluationProvider(input: EvaluationProviderConnectInput): Promise<EvaluationProviderResult>;
  /** 清掉这一家保存的内容；断开的正是选中的那一家时，评估环境回到本机。 */
  disconnectEvaluationProvider(provider: EvaluationCloudProvider): Promise<EvaluationProviderResult>;
  /** 返回取消订阅的函数。 */
  subscribe(listener: HarnessEvolutionListener): () => void;
}

/** 返回 `value` 为什么不是合法的 `decide` 入参，合法就返回 `undefined`。桌面端主进程用它做入参校验。 */
export function evolutionDecideProblem(id: unknown, decision: unknown, reason: unknown, agentName?: unknown): string | undefined {
  if (typeof id !== "string" || id.length === 0) return "edit id must be a non-empty string";
  if (decision !== "approve" && decision !== "reject") return "decision must be approve or reject";
  if (reason !== undefined) {
    if (typeof reason !== "string") return "reason must be a string";
    if (reason.length > EVOLUTION_DECISION_REASON_MAX_CHARS) return `reason must be at most ${EVOLUTION_DECISION_REASON_MAX_CHARS} characters`;
    if (decision === "approve") return "reason is only for reject";
  }
  if (agentName !== undefined) {
    if (typeof agentName !== "string" || agentName.trim().length === 0 || agentName.length > 60) return "agentName must be a non-empty string of at most 60 characters";
    if (decision === "reject") return "agentName is only for approve";
  }
  return undefined;
}
