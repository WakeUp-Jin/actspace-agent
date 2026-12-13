import { bootstrapHost } from "../../../packages/host/agent-host/dist/index.js";
import { settleWithinDeadline } from "../../../packages/core/runtime/dist/startup/shutdown.js";
import { setTimeout as delay } from "node:timers/promises";

const dataRoot = process.env.ACTSPACE_HOME;
const host = await bootstrapHost({
  schemaVersion: 1, dataRoot, providers: [], allowedOrigins: [],
  listen: { address: "127.0.0.1", port: 0 }, workspaces: [{ id: "main", name: "Main", path: dataRoot }],
}, {
  log() {},
  bootRuntime: async () => ({
    application: { listSessions: async () => [], subscribeSessionProjection: () => () => {} },
    beginDrain() {}, subscribeTasks: () => () => {}, recovery: () => ({ blocked: "", instances: [{}] }),
    async shutdown() {
      const cleanup = delay(60000);
      const result = await settleWithinDeadline(cleanup, 100);
      if (result.kind === "timeout") throw new Error("incomplete cleanup");
    },
  }),
});
try {
  await host.stop(true);
  process.exit(2);
} catch (error) {
  if (!error.errors?.[0]?.errors?.[0]?.errors?.some(cause => cause.message === "incomplete cleanup")) throw error;
  process.once("message", () => process.exit(0));
  process.send({ kind: "timeout" });
}
