import { install, METHODS, type Registry } from "@actspace/host-methods";
import { ACTSPACE_SERVICE_IDS, getService, provideService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { STATS_READ_MODEL_SERVICE, type StatsSessionReader } from "./types.js";
import { UsageReadModelService } from "./usage-read-model.js";

export const STATS_METHODS_VIEW = serviceView<Registry>(METHODS);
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
  const methods = getService(ctx, STATS_METHODS_VIEW);
  if (methods) ctx.effect?.(() => install(methods, on => {
    on("usage.getStatus", { requestId: "s" }, p => service.getStatus(p.requestId));
    on("usage.cancel", { requestId: "s" }, p => { service.cancel(p.requestId); return null; });
    on("usage.getActivity", { "requestId?": "s", "search?": "text", "model?": "s", "providerId?": "s",
      "kind?": "s", "sessionId?": "s", "range?": value => typeof value === "string" || !!value && typeof value === "object",
      "status?": "s", "scope?": "s", "requestRowsPage?": "o", "workspaceRoot?": "s",
      "utcOffsetMinutes?": value => Number.isInteger(value) }, p => service.getActivity(p));
    on("harnessStats.query", { requestId: "s", kind: "s", filter: "o", "compare?": "o" }, p => service.queryHarnessStats(p));
    on("harnessStats.getStatus", {}, () => service.getHarnessStatus());
    on("harnessStats.cancel", { requestId: "s" }, p => { service.cancelHarnessStats(p.requestId); return null; });
  }), "stats.methods");
  ctx.effect?.(() => () => service.dispose(), "stats.read-model");
}
