import { provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { IM_EMAIL_SERVICE } from "./service-keys.js";
import { accountPresets, createEmailSource } from "./service.js";

export const inject = Object.freeze(["im.subscription"]);

export function apply(ctx: CordisContext): void {
  const subscription = requireService(ctx, SUBSCRIPTION_SERVICE, "im-email");
  const source = createEmailSource();
  if (!ctx.effect) throw new Error("来源登记需要插件生命周期 effect。");
  ctx.effect(() => subscription.registerSource({ definition: { kind: source.kind, displayName: "邮件", configSchema: source.configSchema, supportsReply: true, channel: { nameFrom: "email" }, accountPresets }, plugin: source }));
  provideService(ctx, IM_EMAIL_SERVICE, source);
}
