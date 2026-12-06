import type { BoardTaskStatus } from "./board";

/**
 * Space 统计（右栏「统计」标签）。口径见 docs/design-docs/多智能体协作/front-space-统计.md §3。
 * 统计库只回答「这个 Space 的会话各自用了多少」（`SpaceUsageStats`）；
 * 主进程再把消息记录、看板、成员名单拼进去，得到界面用的 `SpaceStats`。
 */

/** 一组会话的模型请求合计，和「设置 › 使用统计」同一个算法。缓存命中 = cacheRead ÷（input + cacheRead + cacheWrite），由界面算。 */
export type SpaceStatsUsage = {
  readonly requestCount: number;
  /** 有定价的请求花费合计（折成美元）。 */
  readonly costUsd: number;
  /** 有 token 用量但缺定价的请求数；大于 0 时界面写「部分未知」，不给偏小的数。 */
  readonly unknownCostRequestCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
};

/** 统计库里一个「Space 会话」（协调 Agent 或成员的会话）的数；用量含它派出的子智能体会话。 */
export type SpaceSessionStats = {
  readonly sessionId: string;
  /** 会话目录里记的所属 Agent；协调 Agent 的会话没有。 */
  readonly ownerAgentId?: string;
  readonly usage: SpaceStatsUsage;
  /** 轮数、失败轮数、干活时长只算这个会话自己（子智能体在它的轮里面跑，不另算）。 */
  readonly runs: number;
  readonly failedRuns: number;
  /** 每一轮从开始到结束的毫秒数相加；还在跑的那一轮算到查询时刻。 */
  readonly busyMs: number;
  /** 这个会话派出过几个子智能体。 */
  readonly subagents: number;
};

/** 统计库按 Space 查出来的结果（主进程用，界面不直接读）。 */
export type SpaceUsageStats = {
  readonly spaceId: string;
  readonly sessions: readonly SpaceSessionStats[];
  /** Space 里所有会话（含子智能体会话）按模型分，花费从多到少。 */
  readonly models: readonly SpaceStatsModel[];
  readonly tools: {
    readonly calls: number;
    readonly failed: number;
    readonly approvalWaitMs: number;
    /** 调用次数从多到少；界面只取前 4 个。 */
    readonly top: readonly { readonly name: string; readonly calls: number }[];
  };
};

export type SpaceStatsModel = {
  /** 模型名；统计库里没记模型的请求写「未知模型」。 */
  readonly model: string;
  readonly requestCount: number;
  readonly costUsd: number;
  readonly unknownCostRequestCount: number;
};

/** 「按 Agent」表里的一行。第一行是协调 Agent，后面按成员顺序，已移出的成员排在最后。 */
export type SpaceStatsAgent = {
  readonly role: "coordinator" | "member";
  /** 成员才有。 */
  readonly agentId?: string;
  readonly name: string;
  /** 成员才有；协调 Agent 用 Space 自己的头像。 */
  readonly avatar?: number;
  /** 已移出 Space：名字用浅色，后面跟「已移出」。 */
  readonly removed: boolean;
  /** 这个 Agent 的会话加上它派出的子智能体会话。 */
  readonly usage: SpaceStatsUsage;
  readonly busyMs: number;
  readonly runs: number;
  readonly failedRuns: number;
  readonly subagents: number;
};

/** 消息往来：Space 消息记录里按发送方、接收方数的条数。你直接打的字不在消息记录里，不算。 */
export type SpaceStatsMessages = {
  readonly coordinatorToMembers: number;
  readonly membersToCoordinator: number;
  /** 上面「成员 → 协调 Agent」里，其中交结果的条数。 */
  readonly membersResults: number;
  readonly externalToCoordinator: number;
  /** 上面「外面 → 协调 Agent」按来源分（来源标识，如 `feishu`；界面翻成显示名）；条数从多到少。 */
  readonly externalBySource: readonly { readonly source: string; readonly count: number }[];
  readonly coordinatorToExternal: number;
};

export type SpaceStatsBoardMember = {
  readonly agentId: string;
  readonly name: string;
  readonly avatar?: number;
  readonly removed: boolean;
  readonly done: number;
  /** 进行中的任务数。 */
  readonly inProgress: number;
};

/** 当前看板上的任务按状态数。「平均做完」= 已完成任务从派出到第一次标成完成的时间的平均；没有已完成任务时没有。 */
export type SpaceStatsBoard = {
  readonly total: number;
  readonly byStatus: Readonly<Record<BoardTaskStatus, number>>;
  readonly averageDoneMs?: number;
  /** 手上有任务的成员；按成员顺序，已移出的在最后。 */
  readonly members: readonly SpaceStatsBoardMember[];
};

export type SpaceStatsTools = {
  readonly calls: number;
  readonly failed: number;
  readonly approvalWaitMs: number;
  /** 调用次数最多的 4 个，名字就是工具名。 */
  readonly top: readonly { readonly name: string; readonly calls: number }[];
};

/** `spaces.stats(spaceId)` 的返回。 */
export type SpaceStats = {
  readonly spaceId: string;
  readonly generatedAt: string;
  readonly createdAt: string;
  readonly archivedAt?: string;
  /** 四个总数：`usage` 含 Space 里全部会话（包括已移出的成员和子智能体会话）。 */
  readonly totals: {
    readonly usage: SpaceStatsUsage;
    readonly busyMs: number;
    readonly runs: number;
    readonly failedRuns: number;
  };
  readonly agents: readonly SpaceStatsAgent[];
  readonly messages: SpaceStatsMessages;
  readonly board: SpaceStatsBoard;
  readonly tools: SpaceStatsTools;
  /** 按花费从多到少。 */
  readonly models: readonly SpaceStatsModel[];
};
