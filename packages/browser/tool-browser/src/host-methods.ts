import { install, type Registry } from "@actspace/host-methods";
import type { BrowserBridgeService } from "./browser-bridge-service.js";
export { BrowserBridgeService } from "./browser-bridge-service.js";

export function registerBrowserMethods(registry: Registry, browser: BrowserBridgeService) {
  return install(registry, (on) => {
    on("browserBridge.getStatus", {}, () => browser.getStatus());
    on("browserBridge.connect", {}, () => browser.connect());
    on("browserBridge.selectSourceExtension", { path: "s" }, (p) => browser.setSourceExtension(p.path));
    on("browserBridge.switchToBundledExtension", {}, () => browser.setSourceExtension(null));
    on("browserBridge.prepareUpdate", {}, () => browser.prepareUpdate());
    on("browserBridge.disconnect", {}, () => browser.disconnect());
    on("browserBridge.selectInstance", { instanceId: v => typeof v === "string" && v.length <= 4096 && !v.includes("\0") }, (p) => browser.selectInstance(p.instanceId));
    on("browserBridge.extensionDirectory", {}, async () => ({
      path: (await browser.getStatus()).extensionDir ?? browser.extensionDir,
    }));
    on("browserBridge.installFromRepo", {}, () => browser.buildAndInstall());
    on("browserBridge.installNativeHost", {}, () => browser.installNativeHost());
  });
}
