// Real Host transport, observations and connection plugin. Only session content is deterministic.
import { bootstrapHost } from "../../../packages/host/agent-host/dist/bootstrap.js";
import { createConnections } from "../../../packages/connections/connections/dist/plugin.js";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const root = process.env.ACTSPACE_HOME;
const workspace = join(root, "workspace");
await mkdir(workspace, { recursive: true });
let delta;
const host = await bootstrapHost({
  schemaVersion: 1, dataRoot: root, listen: { address: "127.0.0.1", port: Number(process.argv[2]) },
  allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: workspace }], providers: [],
}, {
  log() {},
  async bootRuntime({ settings, registry, observations, onLiveEvent }) {
    const links = createConnections(registry, { root, settings, epoch: observations.epoch, appVersion: "fixture" });
    await links.open();
    delta = (message, sessionId) => onLiveEvent({
      kind: "assistant-delta", agentRunId: "run", sessionId, turnId: "turn", requestId: "request", messageId: "msg", message,
    });
    return {
      application: {
        listSessions: async () => [],
        subscribeSessionProjection: () => () => {},
        readSessionObservation: async ({ sessionId }) => ({ snapshot: { sessionId, historyGeneration: 7 } }),
        taskCommand: async ({ sessionId }) => ({
          snapshot: { sessionId, paused: false, revision: 0, queue: [], tasks: [], runs: [] },
        }),
      },
      methods: { acquireSession: async () => ({ getService: () => ({}), release() {} }) },
      beginDrain() {}, waitForOwnedRuns: async () => {}, backgroundTask: async () => false,
      activeSubagents: () => 0, recovery: () => ({ blocked: "", instances: [{}] }),
      subscribeTasks: () => () => {}, shutdown: () => links.dispose(),
    };
  },
});
process.on("disconnect", () => void host.stop());
process.on("message", async ({ message, sessionId }) => {
  if (!message) process.send(await host.auth.createPairCode());
  else {
    delta(message, sessionId);
    process.send({ sent: true });
  }
});
process.send({ port: host.port, epoch: host.epoch, hostId: host.hostId, state: host.state() });
