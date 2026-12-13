import { getService, provideService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import type { ServiceSettings } from "./store.js";

// Only the public settings projection enters the plugin tree. Purpose-specific
// credential readers are handed directly to the owning global plugins.
type SettingsPort = Pick<ServiceSettings, "snapshot" | "update" | "subscribe">;
export const SETTINGS_HOST = serviceKey<SettingsPort>("actspace.host.settings");
export const SETTINGS_SERVICE = serviceKey<SettingsPort>("settings.service");
export function apply(ctx: CordisContext) {
  const settings = getService(ctx, SETTINGS_HOST);
  if (settings) provideService(ctx, SETTINGS_SERVICE, {
    snapshot: () => settings.snapshot(), update: input => settings.update(input),
    subscribe: listener => settings.subscribe(listener),
  });
}
