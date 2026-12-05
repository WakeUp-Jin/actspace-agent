import { type CordisContext, provideService, requireService } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { createGitHubSource } from "./service.js";
import { IM_GITHUB_SERVICE } from "./service-keys.js";

export const inject = Object.freeze(["im.subscription"]);

export function apply(ctx: CordisContext): void {
  const subscriptions = requireService(ctx, SUBSCRIPTION_SERVICE, "im-github");
  const source = createGitHubSource();
  const unregister = subscriptions.registerSource({
    definition: {
      kind: source.kind,
      displayName: "GitHub",
      configSchema: source.configSchema,
      supportsReply: true,
      channel: { nameFrom: "login", route: { label: "仓库", field: "repositories", targets: "field" } },
    },
    plugin: source,
  });
  provideService(ctx, IM_GITHUB_SERVICE, source);
  ctx.effect?.(() => unregister, "im.github");
}
