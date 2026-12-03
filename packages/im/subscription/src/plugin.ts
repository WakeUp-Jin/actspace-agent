import { provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { SPACE_SERVICE } from "@actspace/space";
import { SUBSCRIPTION_HOST_PORT, SUBSCRIPTION_SERVICE } from "./service-keys.js";
import { createSubscriptionService } from "./service.js";

export const inject = Object.freeze(["space.service", "actspace.host.subscription"] as readonly string[]);

export async function apply(ctx: CordisContext): Promise<void> {
  const space = requireService(ctx, SPACE_SERVICE, "Subscription plugin");
  const host = requireService(ctx, SUBSCRIPTION_HOST_PORT, "Subscription plugin");
  const service = createSubscriptionService({ dataRoot: host.dataRoot, secrets: host.secrets, space });
  provideService(ctx, SUBSCRIPTION_SERVICE, service);
  ctx.effect?.(() => () => service.dispose());
  await service.open();
}
