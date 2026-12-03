/** 来源包对外的状态。H 在这里补来源的真实现（`SourcePlugin`），并在装载时经订阅服务的 `registerSource` 登记。 */
export type WebhookSourceService = { readonly kind: "webhook"; readonly registered: boolean };

export function createWebhookSourceSkeleton(): WebhookSourceService {
  return Object.freeze({ kind: "webhook" as const, registered: false });
}
