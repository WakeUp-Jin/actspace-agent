import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { HostClient } from "../../../packages/client/client/dist/host/client.js";
import { requestHostAdmin } from "../../../packages/host/agent-host/dist/admin.js";
import { sessionFileLayout } from "../../../packages/session/session-persistence-jsonl/dist/layout.js";
import { formatConnectionCode } from "../../../packages/util/shared/dist/host-protocol/index.js";

const { WebSocket } = createRequire(resolve("packages/host/agent-host/package.json"))("ws");
const cli = resolve("apps/cli/dist/cli.js");
export async function until(read, why) {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(30);
  }
  assert.fail("Timeout waiting for " + why);
}

// Both processes retain their own isolated roots and port across simulated crashes.
async function instance(root, name, modelPort, faults = false, simulated = false, tool = false) {
  const home = join(root, name);
  const dataRoot = join(home, "data");
  const workspace = join(home, "workspace");
  const desktop = join(home, "desktop");
  const env = { ...process.env, HOME: home, ACTSPACE_HOME: dataRoot, ACTSPACE_DESKTOP_DATA_DIR: desktop };
  await Promise.all([dataRoot, desktop, workspace].map(dir => mkdir(dir, { recursive: true })));
  const config = join(home, "host.json");
  const configure = port => writeFile(config, JSON.stringify({ schemaVersion: 1, hostName: name, dataRoot, allowedOrigins: [],
    listen: { address: "127.0.0.1", port }, workspaces: [{ id: "main", name, path: workspace }] }));
  await configure(0);
  await promisify(execFile)(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture",
    "--type", "openai-completions", "--base-url", `http://127.0.0.1:${modelPort}/v1`, "--model", "fixture", "--key", "fixture-only"], { env });
  let proc, client, exited, port, hostId;
  const pair = async () => (await requestHostAdmin(dataRoot, "pair")).code;
  return {
    workspace, dataRoot, pair, get port() { return port; }, get hostId() { return hostId; },
    async start() {
      const observer = faults ? "space-faults" : simulated ? "hand-trace" : tool ? "hand-tool" : null;
      const preload = observer ? ["--import", new URL("./" + observer + ".mjs", import.meta.url).href] : [];
      proc = spawn(process.execPath, [...preload, cli, "host", "serve", "--config", config, ...(name === "owner" && !simulated ? ["--mock"] : [])],
        { env, stdio: ["ignore", "pipe", "pipe"] });
      exited = once(proc, "exit");
      let stdout = "", stderr = "";
      proc.stdout.on("data", chunk => { stdout += chunk; });
      proc.stderr.on("data", chunk => { stderr += chunk; });
      const line = await until(() => {
        assert.equal(proc.exitCode, null, stderr);
        return stdout.split("\n").slice(0, -1).find(row => row.startsWith('{"hostId"'));
      }, name + " service");
      const info = JSON.parse(line);
      assert.equal(info.state, "ready", stderr);
      if (port) {
        assert.equal(info.port, port);
        assert.equal(info.hostId, hostId);
      } else {
        ({ port, hostId } = info);
        await configure(port);
      }
      const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`);
      await once(ws, "open");
      client = new HostClient(ws);
      await client.authenticate({ code: await pair(), name: "Restart fixture" });
    },
    async kill() {
      if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      await exited;
    },
    call: (method, params, targetHostId) => client.call(method, params, undefined, targetHostId && { targetHostId }),
    async value(method, params) {
      const result = await client.call(method, params);
      assert.equal(result.ok, true, method + ": " + JSON.stringify(result.error ?? result.message));
      return result.value;
    },
    async journal(id) {
      const { journalPath } = sessionFileLayout(dataRoot, id);
      return (await readFile(journalPath, "utf8")).split("\n").slice(0, -1).map(line => JSON.parse(line));
    },
  };
}

// Gate the tail of each answer in the test process. The caller can see prefix
// deltas while the executor is still waiting for the remainder of its stream.
async function provider(reply) {
  const streams = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const bytes of req) body += bytes;
    const { messages, tools } = JSON.parse(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
      id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 } } : {}),
    }) + "\n\n");
    const end = content => {
      emit({ content });
      emit({}, "stop");
      res.end("data: [DONE]\n\n");
    };
    if (!tools?.length) return end("auxiliary");
    if (reply) return reply({ streams, tools, messages, emit, end, finish: () => res.end("data: [DONE]\n\n") });
    const prefix = "回复前半段-" + streams.length;
    streams.push({ messages, prefix, end });
    emit({ role: "assistant", content: prefix });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { streams, port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}

export async function fixture(t, faults = false, reply, simulatedOwner = false, tool = false) {
  const root = await mkdtemp(join(tmpdir(), "space-restart-"));
  const model = await provider(reply);
  let owner, executor;
  t.after(async () => {
    await Promise.all([owner?.kill(), executor?.kill()]);
    model.close();
    await rm(root, { force: true, recursive: true });
  });
  owner = await instance(root, "owner", model.port, faults, simulatedOwner);
  executor = await instance(root, "executor", model.port, false, false, tool);
  await Promise.all([owner.start(), executor.start()]);
  const { revision } = await owner.call("settings.getV4");
  const code = formatConnectionCode({ kind: "direct", host: "127.0.0.1", port: executor.port, code: await executor.pair() });
  const { id: connectionId } = await owner.call("hosts.addByCode", { code, expectedRevision: revision });
  const { id: agentId } = await until(async () => (await owner.value("agents.list", { scope: "imported" }))
    .find(a => a.server?.hostId === executor.hostId && a.runnable), "published default Agent");
  const { space, members } = await owner.value("spaces.create", { name: "Test team", memberAgentIds: [agentId] });
  const spaceId = space.id;
  assert.equal(members[0].sessionId, "");
  assert.equal(members[0].address.sessionId, undefined);
  const member = async () => (await owner.value("spaces.get", { spaceId })).members[0];
  const results = async () => (await owner.value("spaces.messages", { spaceId })).entries.filter(e => e.kind === "result");
  return {
    owner, executor, coordinatorId: space.coordinator.sessionId, streams: model.streams, connectionId, member, results, spaceId, agentId,
    attempts: async () => (await readFile(join(root, "owner", "attempts"), "utf8")).trim().split("\n"),
    send: input => owner.value("spaces.sendMember", { spaceId, agentId, input, requestId: "request-" + input }),
    stream: index => until(() => model.streams[index], "model request " + index),
    session: () => until(async () => (await member()).address.sessionId, "remote session id"),
    coordinator: () => owner.journal(space.coordinator.sessionId),
  };
}
