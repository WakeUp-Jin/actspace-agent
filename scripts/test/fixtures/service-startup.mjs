import { registerHooks } from "node:module";

// Child-only failures, without modifying the workspace's installed modules.
const mode = process.env.ACTSPACE_TEST_STARTUP;
globalThis.__ACTSPACE_CLI_VERSION__ = "integration-42";
registerHooks({
  resolve(name, context, next) {
    if (mode === "ports" && name === "@actspace/agent-host/node-ports") throw new Error("synthetic-private-marker");
    return next(name, context);
  },
  load(url, context, next) {
    // The checkout resolves a workspace package, the Windows distribution a plain directory.
    const runtime = url.endsWith("/core/runtime/dist/index.js") || url.endsWith("/@actspace/runtime/dist/index.js");
    if (mode === "runtime" && runtime) throw new Error("synthetic-private-marker");
    if (mode === "optional" && url.endsWith("/english-learning/dist/plugin.js")) {
      throw new Error("synthetic-private-marker");
    }
    const loaded = next(url, context);
    if (mode === "pause" && runtime) {
      const wait = 'if (process.connected) { process.send({kind:"inside-boot"}); await new Promise(resolve => process.once("disconnect", resolve)); }\n';
      return { ...loaded, source: wait + loaded.source };
    }
    return loaded;
  },
});
