import type { DesktopBridge } from "@actspace/shared/desktop-bridge";

/** Only explicit requests change these in-memory grants. Relaunching the mock service keeps them. */
export function createComputerUsePermissions(params: URLSearchParams): DesktopBridge["computerUse"]["permissions"] {
  const granted = params.get("permissions");
  const permissions = {
    accessibility: granted === null || granted === "accessibility",
    screenRecording: granted === null || granted === "screenRecording",
  };
  return async ({ request }) => {
    if (request) permissions[request] = true;
    if (granted === "updated" && (!permissions.accessibility || !permissions.screenRecording)) {
      return { ...permissions, recovery: "changed" };
    }
    return { ...permissions };
  };
}
