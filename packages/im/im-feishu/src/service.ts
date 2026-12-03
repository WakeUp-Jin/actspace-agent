/** 来源包对外的状态。H 在这里补来源的真实现（`SourcePlugin`），并在装载时经订阅服务的 `registerSource` 登记。 */
export type FeishuSourceService = { readonly kind: "feishu"; readonly registered: boolean };

export function createFeishuSourceSkeleton(): FeishuSourceService {
  return Object.freeze({ kind: "feishu" as const, registered: false });
}
