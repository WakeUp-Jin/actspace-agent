import { provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { IM_FEISHU_SERVICE } from "./service-keys.js";
import { createFeishuSource } from "./service.js";

export const inject = Object.freeze(["im.subscription"]);

export function apply(ctx: CordisContext): void {
  const subscription = requireService(ctx, SUBSCRIPTION_SERVICE, "im-feishu");
  const source = createFeishuSource();
  if (!ctx.effect) throw new Error("来源登记需要插件生命周期 effect。");
  ctx.effect(() => subscription.registerSource({ definition: { kind: source.kind, displayName: "飞书", configSchema: source.configSchema, supportsReply: true, channel: { nameFrom: "appId", route: { label: "群", field: "chats", targets: "source" } } }, plugin: source }));
  provideService(ctx, IM_FEISHU_SERVICE, source);
}
