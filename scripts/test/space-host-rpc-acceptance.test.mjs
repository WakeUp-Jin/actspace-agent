// Space V1 backend acceptance, item 19: over the real Host RPC (`actspace host serve --mock`, a real process), `sessions.create`
// with a global Agent's `agentId` makes a session that Agent owns; a local Agent and a missing Agent are refused with the reason,
// and no session is created for them. Needs apps/cli and the packages built (the same as host-roundtrip-process.test.mjs).
import { realpathSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { once } from "node:events";
import { createServer } from "node:net";

const require = createRequire(realpathSync(resolve("packages/host/agent-host/package.json")));
const { WebSocket } = require("ws");
const exec = promisify(execFile);
const cli = resolve("apps/cli/dist/cli.js");
const { writeAgentRecord } = await import(pathToFileURL(resolve("packages/space/roster/dist/index.js")).href);

const temps = [];
test.after(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`);
  let next = 1;
  const pending = new Map();
  ws.on("message", (bytes) => {
    const value = JSON.parse(String(bytes));
    const entry = pending.get(value.id);
    if (!entry) return;
    pending.delete(value.id);
    value.error
      ? entry.reject(Object.assign(new Error(value.error.message ?? JSON.stringify(value.error)), { rpc: value.error }))
      : entry.resolve(value.result);
  });
  return {
    ws,
    async call(method, params = {}) {
      if (ws.readyState === 0) await once(ws, "open");
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    },
  };
}

async function freePort() {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  return port;
}

test("item 19: Host RPC sessions.create with a global Agent id creates a session it owns; a local or missing Agent is refused with the reason", {
  timeout: 180_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-space-rpc-"));
  temps.push(root);
  const dataRoot = join(root, "data"),
    workspace = join(root, "workspace");
  await Promise.all([mkdir(dataRoot), mkdir(workspace)]);
  await writeAgentRecord(dataRoot, { id: "agt_global", name: "全局的", description: "名册里的 Agent", origin: "user" });
  const local = await writeAgentRecord(dataRoot, {
    id: "agt_local",
    name: "局部的",
    description: "只在一个 Space 里",
    origin: "user",
  });
  const localFile = join(dataRoot, "agents", "agt_local", "agent.json");
  assert.equal(
    JSON.parse(await readFile(localFile, "utf8")).id,
    local.id,
    "the record file is where the test expects it",
  );
  await writeFile(localFile, JSON.stringify({ ...local, scope: { space: "spc_elsewhere" } }, null, 2));

  const config = join(dataRoot, "host.json");
  const port = await freePort();
  const env = { ...process.env, HOST_FIXTURE_KEY: "fixture-only" };
  await writeFile(
    config,
    JSON.stringify({
      schemaVersion: 1,
      dataRoot,
      listen: { address: "127.0.0.1", port },
      allowedOrigins: [],
      workspaces: [{ id: "main", name: "Fixture", path: workspace }],
      providers: [
        {
          id: "fixture",
          type: "openai-completions",
          baseUrl: "http://127.0.0.1:1",
          keyEnv: "HOST_FIXTURE_KEY",
          models: ["test"],
        },
      ],
      defaultModel: "fixture/test",
    }),
  );
  const host = spawn(process.execPath, [cli, "host", "serve", "--config", config, "--mock"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    error = "";
  host.stderr.on("data", (bytes) => {
    error += bytes;
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Host start timed out ${error}`)), 60_000);
      host.stdout.on("data", (bytes) => {
        output += bytes;
        if (output.includes("hostId")) {
          clearTimeout(timer);
          resolve();
        }
      });
      host.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Host exited ${code}: ${error}`));
      });
    });
    const management = async (command) =>
      JSON.parse((await exec(process.execPath, [cli, "host", command, "--config", config], { env })).stdout);
    const rpc = client(port);
    const code = await management("pair");
    await rpc.call("host.hello", { protocol: "actspace-host/1" });
    await rpc.call("auth.pair", { code: code.code, name: "Space acceptance" });

    const owned = await rpc.call("sessions.create", { workspaceId: "main", agentId: "agt_global" });
    const plain = await rpc.call("sessions.create", { workspaceId: "main" });
    const listed = await rpc.call("sessions.list", {});
    const items = Array.isArray(listed) ? listed : listed.items;
    assert.equal(
      items.find((item) => item.sessionId === owned.sessionId)?.ownerAgentId,
      "agt_global",
      JSON.stringify(items),
    );
    assert.equal(
      items.find((item) => item.sessionId === plain.sessionId)?.ownerAgentId,
      undefined,
      "a session made without agentId stays a base session",
    );

    await assert.rejects(
      rpc.call("sessions.create", { workspaceId: "main", agentId: "agt_local" }),
      (error) => /local Agent|promote/.test(error.message),
      "a local Agent is refused with the instruction to promote it",
    );
    await assert.rejects(
      rpc.call("sessions.create", { workspaceId: "main", agentId: "agt_missing" }),
      (error) => /not in this Host's roster|deleted/.test(error.message),
      "a missing Agent is refused, not turned into a base session",
    );
    const after = await rpc.call("sessions.list", {});
    assert.equal((Array.isArray(after) ? after : after.items).length, 2, "the refused calls created nothing");

    rpc.ws.close();
    await once(rpc.ws, "close");
    const exited = once(host, "exit");
    await management("stop");
    const [exitCode] = await exited;
    assert.equal(exitCode, 0, error);
  } finally {
    if (host.exitCode === null) {
      const exited = once(host, "exit");
      host.kill("SIGKILL");
      await exited;
    }
  }
});
