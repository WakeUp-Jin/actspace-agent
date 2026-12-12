import { serviceKey } from "@actspace/cordis-adapter";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { SessionQueryCatalog, SessionQuerySource } from "@actspace/session-storage";
import type {
  ContextPanelBashStats,
  ContextPanelEvent,
  ContextPanelManifest,
  ContextPanelModel,
  ContextPanelStats,
  ContextPanelTrendPoint,
  ContextPanelTruncation,
  HarnessStatsQueryInput,
  HarnessStatsQueryResult,
  HarnessStatsSyncStatus,
  SessionListPage,
  SessionListPageInput,
  SpaceUsageStats,
  UsageActivitySnapshot,
  UsageQueryProgress,
  UsageStatisticsGetInput,
} from "@actspace/shared";
import type { RuntimeGlobalSessionSummary, RuntimeSessionSnapshot } from "@actspace/shared/runtime-v2";

/**
 * 统计读取服务的接口。方法和签名照搬桌面端 `UsageReadModelService`（`apps/desktop/src/main/runtime-v2/usage-read-model.ts`）
 * 对外的那几个，P1 把实现搬进本包时不改它们，桌面端的 IPC 处理函数改成经服务调用。
 */
export const STATS_READ_MODEL_SERVICE_ID = "stats.read-model" as const;

/** 单个会话的上下文历史查询结果；字段和桌面端 `ContextHistoryResult`（`context-history-query.ts`）一致。 */
export type ContextHistoryResult = {
  generation: string;
  revision: number;
  target: number;
  logicalAgentScopeId: string;
  previous: ContextPanelManifest | null;
  model: ContextPanelModel | null;
  stats: ContextPanelStats;
  bash: ContextPanelBashStats;
  trend: ContextPanelTrendPoint[];
  events: ContextPanelEvent[];
  limits: { trend: ContextPanelTruncation; events: ContextPanelTruncation };
};

/** `contextHistory` 的返回：已有的结果，加后台同步的状态。 */
export type ContextHistoryReply = {
  result: ContextHistoryResult | null;
  syncing: boolean;
  error?: string;
  fallback?: boolean;
  indexedThroughSeq?: number;
};

/**
 * 读取模型读会话日志用的读取接口，替换原来对 `DesktopRuntimeRegistry` 的依赖。
 * 形状照搬原来 `usage-read-model.ts` 里的 `Reader`；Host 里用会话存储实现它。
 */
export interface StatsSessionReader {
  sessionQuerySource?(sessionId: string): Promise<SessionQuerySource | null>;
  sessionQuerySources?(): Promise<SessionQueryCatalog | null>;
  globalSessionSummaries(): Promise<readonly RuntimeGlobalSessionSummary[]>;
  readSessionEventBatch?(sessionId: string, input: { cursor?: string; throughSeq: number }): Promise<{ events: readonly SessionEventEnvelopeV1[]; cursor: string; done: boolean }>;
  inspectSession(sessionId: string): Promise<RuntimeSessionSnapshot>;
  inspectSessionEvents(sessionId: string): Promise<readonly SessionEventEnvelopeV1[]>;
}

export interface StatsReadModelService {
  contextHistory(source: SessionQuerySource, consumerId: string, retry?: boolean): ContextHistoryReply;
  releaseContext(sessionId: string, consumerId: string): void;
  /** 实时事件和日志更新时调用；读取模型在查询时才比对版本，这里不触发索引。 */
  invalidate(): void;
  getActivity(input: UsageStatisticsGetInput): Promise<UsageActivitySnapshot | null>;
  /** 一个 Space 的用量、轮次、工具；含这个 Space 的会话派出的子智能体会话。 */
  getSpaceUsage(spaceId: string, records?: Iterable<import("@actspace/shared/host-protocol").CallRecord>): Promise<SpaceUsageStats>;
  getStatus(requestId: string): UsageQueryProgress | null;
  cancel(requestId: string): void;
  queryHarnessStats(input: HarnessStatsQueryInput): Promise<HarnessStatsQueryResult>;
  getHarnessStatus(): HarnessStatsSyncStatus;
  cancelHarnessStats(requestId: string): void;
  getSessionPage(input: SessionListPageInput): Promise<SessionListPage>;
  dispose(): Promise<void>;
}

export const STATS_READ_MODEL_SERVICE = serviceKey<StatsReadModelService>(STATS_READ_MODEL_SERVICE_ID);
