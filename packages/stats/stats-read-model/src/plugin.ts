import { ACTSPACE_SERVICE_IDS, getService, provideService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { STATS_READ_MODEL_SERVICE, type StatsSessionReader } from "./types.js";
import { UsageReadModelService } from "./usage-read-model.js";

export const STATS_HOST_VIEW = serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession);
export const STATS_SESSIONS_VIEW = serviceView<{
  querySource: NonNullable<StatsSessionReader["sessionQuerySource"]>;
  querySources: NonNullable<StatsSessionReader["sessionQuerySources"]>;
  globalSessionSummaries: StatsSessionReader["globalSessionSummaries"];
  readEventBatch: NonNullable<StatsSessionReader["readSessionEventBatch"]>;
  inspect: StatsSessionReader["inspectSession"];
  inspectEvents: StatsSessionReader["inspectSessionEvents"];
}>(ACTSPACE_SERVICE_IDS.sessionRuntime);

export const inject = ["actspace.host.session", "session.runtime"];

/** 会话 Runtime 统一负责读取所选存储后端；统计不依赖桌面进程。 */
export function apply(ctx: CordisContext): void {
  const host = getService(ctx, STATS_HOST_VIEW);
  const sessions = getService(ctx, STATS_SESSIONS_VIEW);
  if (!host || !sessions) throw new Error("统计读取需要会话 Runtime 和数据目录。");
  const reader: StatsSessionReader = {
    sessionQuerySource: id => sessions.querySource(id),
    sessionQuerySources: () => sessions.querySources(),
    globalSessionSummaries: () => sessions.globalSessionSummaries(),
    readSessionEventBatch: (id, input) => sessions.readEventBatch(id, input),
    inspectSession: id => sessions.inspect(id),
    // 低频降级接口；常规查询使用有界批次，不随实时事件整份读取。
    inspectSessionEvents: id => sessions.inspectEvents(id),
  };
  const service = new UsageReadModelService(reader, host.dataRoot);
  provideService(ctx, STATS_READ_MODEL_SERVICE, service);
  ctx.effect?.(() => () => service.dispose(), "stats.read-model");
}
