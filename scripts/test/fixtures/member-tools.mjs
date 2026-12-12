import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { endpoint, waitForPeer } from "./peer-loop.mjs";
import { serverAgentId } from "../../../packages/util/shared/dist/index.js";
import { formatConnectionCode, HOST_LIMITS } from "../../../packages/util/shared/dist/host-protocol/index.js";
import { AgentRoster } from "../../../packages/space/roster/dist/index.js";
import { BoardManager } from "../../../packages/space/space-board/dist/service.js";
import { SpaceManager } from "../../../packages/space/space/dist/service.js";
import { memberTools } from "../../../packages/space/space/dist/member-tools.js";
import { createCoreCodecRegistry } from "../../../packages/session/session-journal/dist/index.js";
import { SessionStore } from "../../../packages/session/session-persistence/dist/index.js";
import { JsonlSessionStorage } from "../../../packages/session/session-persistence-jsonl/dist/index.js";
import { MemberFiles, createSpaceRemoteHostPort } from "../../../packages/host/agent-host/dist/member-tools.js";
import { HostUploads } from "../../../packages/host/agent-host/dist/uploads.js";
import { HostArtifacts } from "../../../packages/host/agent-host/dist/artifacts.js";
import { NodeArtifactStore } from "../../../packages/host/agent-host/dist/node-ports/artifact-store.js";
import { createSpaceRemoteTools } from "../../../packages/server-agent/tool-space-remote/dist/tools.js";

const dataRoot = process.env.ACTSPACE_HOME;
const workspaceRoot = join(process.env.HOME, "workspace");
const bytes = Buffer.alloc(HOST_LIMITS.chunkBytes + 133, 97);
await mkdir(workspaceRoot, { recursive: true });
const registry = createCoreCodecRegistry();
const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "tools", registry });
const store = new SessionStore({ registry }, storage);
const handles = new Map();
const runtime = {
  async create(_, ownership) {
    const sessionId = randomUUID();
    handles.set(
      sessionId,
      await store.create({
        sessionId,
        space: ownership.space,
        createdAt: new Date().toISOString(),
        lineage: null,
        createdWith: {
          profileId: "test",
          runtimeContractVersion: "1",
          manifestDigest: "test",
          plugins: [],
          codecSetDigest: registry.digest,
        },
      }),
    );
    return sessionId;
  },
  async open(id) {
    if (!handles.has(id)) handles.set(id, await store.open(id));
    return handles.get(id);
  },
  prepare() {},
  async wakeSession() {},
  async wakePendingSessions() {},
  async setPermissionMode() {},
  hold() {
    return () => {};
  },
};
const roster =
  process.argv[2] === "owner"
    ? new AgentRoster({ dataRoot })
    : {
        list: async () => [
          {
            id: "agt_main",
            name: "Worker",
            avatar: 1,
            description: "",
            model: { model: "openai:gpt-server", thinking: null },
            scope: "global",
            runnable: true,
          },
        ],
        observe: () => () => {},
        syncServerAgents: async () => {},
      };
const ep = await endpoint(process.env.HOME, roster, {}, Number(process.argv[3]));
assert.equal(ep.root, dataRoot);
assert.equal(ep.desktop, process.env.ACTSPACE_DESKTOP_DATA_DIR);
const { calls, peers } = ep.service;
const board = new BoardManager({ dataRoot });
const service = new SpaceManager({
  dataRoot,
  roster,
  board,
  runtime: () => runtime,
  connections: () => ep.service,
  onError: (e) => console.error(e),
});
if (process.argv[2] === "owner") await service.start();
const uploads = new HostUploads(join(dataRoot, "host-uploads"));
const artifacts = new HostArtifacts(uploads, new NodeArtifactStore(dataRoot));
const port = createSpaceRemoteHostPort({ memberFiles: new MemberFiles(dataRoot, uploads, artifacts), artifacts });
port.bind({ online: (id) => peers.online().some((p) => p.pairingId === id), send: (p) => calls.send(p) });
let sessionId, binding, active;
const sessions = new Set();
const accepted = join(dataRoot, "accepted.json");
calls.setExecutor({
  async ensure(b, id) {
    sessions.add(id);
    binding = b;
    sessionId = id;
    return workspaceRoot;
  },
  async submit(id, call) {
    assert.equal(id, sessionId);
    await writeFile(accepted, JSON.stringify([id, call.callId]));
    active = call;
    return "task";
  },
  async inspect(id, callId) {
    const saved = await readFile(accepted, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    return saved === JSON.stringify([id, callId]) ? { state: "running", taskId: "task" } : null;
  },
  async permission() {},
});
calls.setMemberHandler(
  memberTools(service, board, calls, ep.hostId, port, async (id) => {
    assert.equal(id, sessionId);
    return { workspaceRoot, space: { binding } };
  }),
);
const tools = createSpaceRemoteTools(
  {
    getOpen: () => ({ header: { space: { spaceId: binding.spaceId, role: "worker", binding } } }),
    memberCall: () => active,
  },
  port,
);
async function execute(name, args, callId = name) {
  const result = await tools
    .find((item) => item.definition.name === name)
    .executor.execute(args, {
      sessionId,
      agentRunId: "run",
      callId,
      workspaceRoot,
      signal: new AbortController().signal,
    });
  return result;
}
async function run(name, args, id) {
  const result = await execute(name, args, id);
  assert.equal(result.status, "completed", JSON.stringify(result));
  return result.modelOutput[0].text;
}
const commands = {
  async pair() {
    return {
      hostId: ep.hostId,
      port: ep.port,
      code: formatConnectionCode({
        kind: "direct",
        host: "127.0.0.1",
        port: ep.port,
        code: (await ep.auth.createPairCode()).code,
      }),
    };
  },
  async create({ hostId, code }) {
    const { id: pairingId } = await ep.user("hosts.addByCode", { expectedRevision: ep.settings.revision, code });
    const agentId = serverAgentId(hostId);
    await waitForPeer(async () => !!(await roster.get(agentId))?.model, "published agent");
    const { space } = await service.create({ name: "Build", workDir: workspaceRoot, memberAgentIds: [agentId] });
    await writeFile(join(workspaceRoot, "a.bin"), bytes);
    const send = calls.send.bind(calls),
      offsets = [];
    let interrupt = true,
      lookups = 0;
    calls.send = async (op) => {
      if (op.method === "file.upload" && op.payload.op === "write" && op.payload.offset > 0 && interrupt) {
        interrupt = false;
        throw Error("chunk interrupted");
      }
      const result = await send(op);
      if (op.method === "file.upload" && op.payload.op === "begin") offsets.push(result.offset);
      if (op.method === "file.lookup") lookups++;
      if (op.method === "file.place") throw Error("lost ack");
      return result;
    };
    const upload = () =>
      service.sendFileToServer({
        sessionId: space.coordinator.sessionId,
        to: agentId,
        path: "a.bin",
        deliveryId: "transfer",
      });
    await assert.rejects(upload, /chunk interrupted/);
    const { path } = await upload();
    assert.deepEqual(offsets, [0, HOST_LIMITS.chunkBytes]);
    assert.equal(lookups, 2);
    assert.equal((await upload()).path, path);
    calls.send = send;
    await writeFile(join(workspaceRoot, "a.bin"), "changed");
    await assert.rejects(upload, /Different file/);
    let failRead = true;
    calls.send = async (op) => {
      if (op.method === "file.read" && op.payload.offset > 0 && failRead) {
        failRead = false;
        throw Error("interrupted read");
      }
      return send(op);
    };
    const { callId } = await service.sendMember(space.id, agentId, "start", "stable");
    await waitForPeer(() => calls.get(pairingId, callId)?.receipt?.state === "running", "active before hand");
    await service.setServerMode(space.id, agentId, "hand");
    await assert.rejects(upload, { code: "SERVER_IS_HAND" });
    return { id: space.id, path, pairingId };
  },
  async tools({ path }) {
    await waitForPeer(() => active, "first task");
    assert.equal(sessions.size, 1);
    assert.deepEqual(await readFile(path), bytes);
    await waitForPeer(
      () => calls.get(binding.pairingId, active.callId)?.receipt?.state === "running",
      "running receipt",
    );
    await waitForPeer(() => calls.bindingState(binding).hand, "hand with existing call");
    assert.equal(calls.admit(binding, sessionId, active.callId), true);
    assert.equal(calls.admit(binding, sessionId), false);
    assert.equal((await execute("message_agents", { to: ["absent"], text: "bad" }, "invalid")).status, "failed");
    await run("message_agents", { to: ["coordinator"], text: "online fixture" }, "online");
    await run("board_update", { op: "post_notice", text: "fixture-notice" });
    assert.match(await run("board_read", {}), /fixture-notice/);
    const send = calls.send.bind(calls);
    let lookups = 0;
    calls.send = async (op) => {
      const result = await send(op);
      if (op.method === "file.lookup") lookups++;
      if (op.method === "file.send") throw Error("lost ack");
      return result;
    };
    assert.equal((await execute("send_file", { path })).status, "failed");
    assert.match(await run("send_file", { path }), /a.bin/);
    assert.equal(lookups, 2);
    await writeFile(path, "changed");
    assert.equal((await execute("send_file", { path })).status, "failed");
    calls.send = send;
  },
  async library({ id }) {
    const messages = (await service.messages(id)).entries;
    assert.equal(messages.filter((entry) => JSON.stringify(entry).includes("online fixture")).length, 1);
    const list = await service.library(id);
    assert.equal(list.length, 1);
    assert.deepEqual(await readFile(list[0].path), bytes);
  },
  async offline() {
    await waitForPeer(() => peers.online().length === 0, "owner disconnect");
    for (const [name, args] of [
      ["board_read", {}],
      ["board_update", { op: "post_notice", text: "ignored" }],
      ["send_file", { path: "a.bin" }],
    ]) {
      assert.equal((await execute(name, args)).failure?.code, "OFFLINE");
    }
    const post = () => run("message_agents", { to: ["coordinator"], text: "offline fixture" });
    assert.match(await post(), /已排队/);
    assert.match(await post(), /已排队/);
    return { binding, sessionId, callId: active.callId };
  },
  async repair({ pairingId, code }) {
    await ep.user("hosts.remove", { connectionId: pairingId, expectedRevision: ep.settings.revision });
    const { id } = await ep.user("hosts.addByCode", { code, expectedRevision: ep.settings.revision });
    assert.notEqual(id, pairingId);
    return id;
  },
  async stale({ id, old }) {
    await waitForPeer(() => peers.online().some((peer) => peer.pairingId === id), "new pairing");
    for (const method of ["member.message", "board.update", "file.send"]) {
      await assert.rejects(
        peers.request(id, { ...old, method, requestId: "stale", payload: { to: ["coordinator"], text: "stale" } }),
        { kind: "FORBIDDEN" },
      );
    }
  },
  async received({ id }) {
    const count = async () =>
      (await service.messages(id)).entries.filter((entry) => JSON.stringify(entry).includes("offline fixture")).length;
    await waitForPeer(count, "offline mail");
    assert.equal(await count(), 1);
    assert.doesNotMatch(JSON.stringify(await board.read(id)), /ignored/);
  },
  async close() {
    await service.dispose();
    await ep.close();
    for (const session of handles.values()) await session.close();
    await storage.close();
    await roster.dispose?.();
    await board.dispose();
  },
};
process.on("message", async ({ name, input }) => {
  try {
    process.send({ value: await commands[name](input) });
  } catch (error) {
    process.send({ error: error.stack });
  }
});
