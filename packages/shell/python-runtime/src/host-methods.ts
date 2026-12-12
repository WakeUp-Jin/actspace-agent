import { install, type Registry } from "@actspace/host-methods";
import type { PythonRuntimeService } from "./python-runtime-service.js";
export { PythonRuntimeService, resolveDesktopPythonRuntime } from "./python-runtime-service.js";
export function registerPythonMethods(registry: Registry, python: PythonRuntimeService) {
  return install(registry, (on) => {
    on("pythonRuntime.getStatus", {}, () => python.getStatus());
    on("pythonRuntime.installExtension", {}, () => python.installExtension());
  });
}
