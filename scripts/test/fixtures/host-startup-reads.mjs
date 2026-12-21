// 给 host-startup-scale.test.mjs 用：在临时目录里准备一份数据目录，往里写任意多个、任意长的会话，
// 再像桌面端那样把 Host 启动起来，数它到报告就绪为止通过 node:fs 读了哪些文件、各多少字节（read-trace-hook.mjs）。
import { execFile, fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const require = createRequire(realpathSync(resolve("packages/host/agent-host/package.json")));
const { WebSocket } = require("ws");
const { HostClient } = await import(new URL("../../../packages/client/client/dist/host/client.js", import.meta.url).href);
const { syntheticSessionEvents } = await import(new URL("../../../packages/session/session-journal/dist/testing.js", import.meta.url).href);
const exec = promisify(execFile);
const cli = resolve("apps/cli/dist/cli.js");
const hook = new URL("./read-trace-hook.mjs", import.meta.url).href;
const TOKEN = "startup-scale-".padEnd(48, "x");

/** 一份全新的数据目录和工作区，配好一个假模型（不会真的去连）：有了模型 Host 才肯建会话。 */
export async function makeFixture() {
  const temp = realpathSync(await mkdtemp(join(tmpdir(), "actspace-startup-scale-")));
  const root = join(temp, "home"), dataRoot = join(root, "data"), workspace = join(root, "workspace"), config = join(root, "host.json");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, dataRoot, listen: { address: "127.0.0.1", port: 0 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Fixture", path: workspace }] }));
  const fixture = { temp, root, dataRoot, config, starts: 0, hosts: [] };
  fixture.env = { ...process.env, HOME: temp, USERPROFILE: temp, ACTSPACE_HOME: dataRoot, ACTSPACE_DESKTOP_DATA_DIR: join(temp, "app") };
  await exec(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions", "--base-url", "http://127.0.0.1:1", "--model", "test", "--key", "fixture-only"], { env: fixture.env });
  fixture.close = async () => {
    for (const host of fixture.hosts.splice(0)) await host.stop();
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  };
  return fixture;
}

/**
 * 和 apps/desktop/src/main/service.ts 启动本机服务的方式一样把 Host 启动一次（多一个 --mock：不连真实模型），等它报告就绪。
 * 返回的 `reads()` 是到调用时为止记下的读取，按 Host 报告就绪之前、之后分开。
 */
export async function startHost(fixture) {
  const trace = join(fixture.temp, `reads-${++fixture.starts}.jsonl`);
  const child = fork(cli, ["host", "serve", "--desktop", "--replace", "--mock", "--config", fixture.config], {
    env: { ...fixture.env, ACTSPACE_READ_TRACE: trace }, silent: true, execArgv: ["--import", hook],
  });
  let logs = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (bytes) => { logs += bytes; });
  const exited = once(child, "exit");
  const clients = [];
  const host = {
    /** 和桌面端退出时一样：断开和 Host 的管道，Host 自己收尾退出。 */
    async stop() {
      for (const client of clients.splice(0)) client.close();
      if (child.connected) child.disconnect();
      const giveUp = setTimeout(() => child.kill("SIGKILL"), 15_000);
      await exited;
      clearTimeout(giveUp);
    },
    async connect() {
      const socket = new WebSocket(`ws://127.0.0.1:${host.port}/rpc`);
      await once(socket, "open");
      const client = new HostClient(socket);
      await client.authenticate({ localToken: TOKEN, name: "startup scale" });
      clients.push(client);
      return client;
    },
    reads() {
      const before = new Map(), after = new Map();
      let current = before;
      // Host 还在跑，最后一行可能只写了一半：只认写完整的行。
      const text = readFileSync(trace, "utf8");
      for (const line of text.slice(0, text.lastIndexOf("\n") + 1).split("\n")) {
        if (!line) continue;
        const entry = JSON.parse(line);
        if (entry.ready) { current = after; continue; }
        const total = current.get(entry.path) ?? { reads: 0, bytes: 0 };
        total.reads += 1;
        total.bytes += entry.bytes;
        current.set(entry.path, total);
      }
      return { before, after };
    },
  };
  fixture.hosts.push(host);
  let timer;
  try {
    const message = once(child, "message").then(([value]) => value);
    child.send({ kind: "start", token: TOKEN });
    const ready = await Promise.race([
      message,
      exited.then(() => { throw new Error(`Host 在就绪前退出了：\n${logs}`); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Host 60 秒内没有报告启动结果：\n${logs}`)), 60_000); }),
    ]);
    // 服务插件没起来时 Host 也会监听，但状态是 blocked，读的东西比正常启动少。
    if (ready.kind !== "listening" || ready.state !== "ready") throw new Error(`Host 没有正常启动：${JSON.stringify(ready)}\n${logs}`);
    host.port = ready.port;
    return host;
  } catch (error) {
    await host.stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 让 Host 自己建一个会话、跑完一轮（假模型的回复），返回它的 id。别的会话都照它的日志克隆，文件头是 Host 写的真文件头。
 * `attachment` 为真时这一轮带一个附件，走客户端上传附件的那几个方法：附件的状态文件也是 Host 自己写的。
 */
export async function createSession(fixture, { attachment = false } = {}) {
  const host = await startHost(fixture);
  try {
    const client = await host.connect();
    const { sessionId } = await client.call("sessions.create", { workspaceId: "main" });
    const uploadIds = [];
    if (attachment) {
      const bytes = Buffer.from("附件里的一行字\n".repeat(12));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const upload = await client.call("uploads.begin", { sessionId, name: "note.txt", size: bytes.length, sha256 });
      await client.call("uploads.write", { sessionId, uploadId: upload.id, offset: 0, data: bytes.toString("base64"), sha256 });
      await client.call("uploads.finish", { sessionId, uploadId: upload.id });
      uploadIds.push(upload.id);
    }
    await client.call("tasks.submit", { sessionId, submissionId: "one", content: "hello", ...(attachment ? { uploadIds } : {}) });
    for (let attempt = 0; attempt < 400; attempt++) {
      const { snapshot } = await client.call("tasks.command", { sessionId, op: "snapshot" });
      if (snapshot.runs[0]?.state === "completed") return sessionId;
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    }
    throw new Error("假模型的那一轮没有跑完");
  } finally {
    await host.stop();
  }
}

export const journalPath = (fixture, sessionId) => join(fixture.dataRoot, "sessions", sessionId, "journal.jsonl");
export const uploadsRoot = (fixture) => join(fixture.dataRoot, "host-uploads");

/** 这个会话提交过的附件：`host-uploads/<上传 id>/` 下 Host 写的状态文件和内容。 */
export function attachmentsOf(fixture, sessionId) {
  const root = uploadsRoot(fixture);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((id) => {
    const path = join(root, id, "state.json");
    if (!existsSync(path)) return [];
    const state = JSON.parse(readFileSync(path, "utf8"));
    return state.sessionId === sessionId ? [{ id, state, content: readFileSync(join(root, id, "content")) }] : [];
  });
}

/**
 * 照 `templateId` 的日志写 `count` 个新会话，每个在后面接上 `events` 条合成事件（序号接着原来的往下排）。返回新会话的 id。
 * 模板会话带附件的话，每个新会话得到自己的一份附件：内容一样，状态文件里的上传 id 和会话 id 换成新的，日志里引用的也跟着换。
 * 传 `sessionIds` 就改写这些已有的会话，用来把同一批会话加长（带附件的模板不支持）。
 */
export function writeSessions(fixture, templateId, { count, events = 0, sessionIds }) {
  const template = readFileSync(journalPath(fixture, templateId), "utf8");
  const last = JSON.parse(template.trimEnd().split("\n").at(-1)).seq;
  // 不要合成的压缩事件：它们里面记着别的事件的序号和位置，接在真实事件后面重排之后对不上。
  const extra = events === 0 ? "" : `${syntheticSessionEvents(events, { compactEvery: 0 }).map((event) => JSON.stringify({ ...event, seq: last + 1 + event.seq })).join("\n")}\n`;
  const attachments = attachmentsOf(fixture, templateId);
  if (sessionIds && attachments.length > 0) throw new Error("带附件的会话不能用 sessionIds 改写：日志里的上传 id 会对不上");
  const ids = sessionIds ?? Array.from({ length: count }, () => randomUUID());
  for (const id of ids) {
    let journal = template.replaceAll(templateId, id);
    for (const attachment of attachments) {
      const uploadId = randomUUID();
      const directory = join(uploadsRoot(fixture), uploadId);
      mkdirSync(directory);
      writeFileSync(join(directory, "content"), attachment.content);
      writeFileSync(join(directory, "state.json"), JSON.stringify({ ...attachment.state, id: uploadId, sessionId: id }));
      journal = journal.replaceAll(attachment.id, uploadId);
    }
    mkdirSync(join(fixture.dataRoot, "sessions", id), { recursive: true });
    writeFileSync(journalPath(fixture, id), journal + extra);
  }
  return ids;
}

/**
 * 把读取汇总成可以比的样子：只看夹具目录里面的，路径里的会话 id 换成 `<id>`，同一种文件合成一行 `{ files, bytes }`。
 * 夹具目录外面读的是 Host 自己的代码，和数据目录里有多少会话没有关系。`unknown` 是没能对上路径的读取，应该是空的。
 */
export function summarize(fixture, reads) {
  const kinds = new Map();
  const unknown = [];
  for (const [path, { bytes }] of reads) {
    if (path.startsWith("fd:")) { unknown.push(path); continue; }
    const inside = relative(fixture.root, resolve(path));
    if (inside.startsWith("..") || isAbsolute(inside)) continue;
    const kind = inside.replaceAll(sep, "/").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>");
    const total = kinds.get(kind) ?? { files: 0, bytes: 0 };
    total.files += 1;
    // 写锁的 owner.json 是这次启动自己写的，里面有进程号，长度会差一两个字节；Host 的管理队列每 100 毫秒轮询一次，
    // 每次都重读自己的那一份，读了几遍只看启动花了多久。所以只数文件，不数字节。
    if (!kind.endsWith("/.writer-lock/owner.json")) total.bytes += bytes;
    kinds.set(kind, total);
  }
  let files = 0, bytes = 0;
  for (const total of kinds.values()) { files += total.files; bytes += total.bytes; }
  return { files, bytes, kinds, unknown };
}
