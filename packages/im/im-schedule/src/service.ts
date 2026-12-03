/** 来源包对外的状态。H 在这里补来源的真实现（`SourcePlugin`），并在装载时经订阅服务的 `registerSource` 登记。 */
export type ScheduleSourceService = { readonly kind: "schedule"; readonly registered: boolean };

export function createScheduleSourceSkeleton(): ScheduleSourceService {
  return Object.freeze({ kind: "schedule" as const, registered: false });
}
