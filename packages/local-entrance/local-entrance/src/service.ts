import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homePath } from "@actspace/shared";

export type EntranceCaller = { kind: "member"; sessionId: string } | { kind: "user" };
export type EntranceHandler = (params: unknown, caller: EntranceCaller) => Promise<unknown>;
export class EntranceError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
export interface LocalEntranceService {
  readonly address: string;
  readonly cliBinDir: string | undefined;
  register(method: string, handler: EntranceHandler): () => void;
  issueToken(sessionId: string): { token: string; revoke(): void };
}
export const COMMAND_MANUAL_TEXT_ID = "system/space/actspace-command-manual";
export function findCliBinDir(resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath): string | undefined {
  const candidates = [resourcesPath && join(resourcesPath, "app", "actspace-cli", "bin"), fileURLToPath(new URL("../../actspace-cli/bin", import.meta.url))];
  return candidates.find((path): path is string => !!path && existsSync(join(path, "actspace.mjs")) && existsSync(join(path, process.platform === "win32" ? "actspace.cmd" : "actspace")));
}
/** Unix 套接字路径的字节数上限：macOS 104、Linux 108（含结尾的 NUL）；留一点余量。 */
const SOCKET_PATH_LIMIT = 100;
/**
 * 入口的地址。默认放在数据目录的 `run/` 下；路径太长（数据目录在很深的位置，或 macOS 的临时目录很长）时，
 * 套接字建不出来，改用 `/tmp` 下按数据目录哈希命名的短路径，同一个数据目录总是得到同一个地址。
 */
export function entranceAddress(dataRoot: string, platform: NodeJS.Platform = process.platform): string {
  const socketPath = homePath(dataRoot, "run", "entrance.sock");
  if (platform === "win32") return `\\\\.\\pipe\\actspace-${createHash("sha256").update(socketPath).digest("hex").slice(0, 24)}`;
  if (Buffer.byteLength(socketPath) < SOCKET_PATH_LIMIT) return socketPath;
  const owner = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  return join("/tmp", `actspace-${owner}-${createHash("sha256").update(dataRoot).digest("hex").slice(0, 12)}`, "entrance.sock");
}
/** 短路径目录已经存在时，必须是自己的、不是链接的目录，别人预先建好的不能用。 */
async function prepareSocketDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error(`入口目录 ${dir} 不是当前用户自己的目录。`);
  }
  await chmod(dir, 0o700);
}
/**
 * 入口没起来时的替身：服务照常存在，命令注册和令牌签发照常，只是没有人在听——`actspace` 命令连不上，退出码 3。
 * 入口只是附加能力，起不来不能拖垮整个 Host。
 */
export function unavailableLocalEntrance(options: { address: string; cliBinDir?: string }): LocalEntranceService & { close(): Promise<void> } {
  const handlers = new Set<string>();
  return {
    address: options.address,
    cliBinDir: options.cliBinDir ?? findCliBinDir(),
    register(method) {
      if (handlers.has(method)) throw new Error(`Entrance method already registered: ${method}`);
      handlers.add(method);
      return () => { handlers.delete(method); };
    },
    issueToken(sessionId) {
      if (!sessionId) throw new Error("Cannot issue entrance token.");
      return { token: randomBytes(32).toString("base64url"), revoke: () => {} };
    },
    async close() {},
  };
}
export async function startLocalEntrance(options: {
  dataRoot: string;
  skill: () => string;
  cliBinDir?: string;
  onError?: (error: unknown) => void;
}): Promise<LocalEntranceService & { close(): Promise<void> }> {
  const windows = process.platform === "win32";
  const address = entranceAddress(options.dataRoot);
  const shortDir = !windows && address !== homePath(options.dataRoot, "run", "entrance.sock");
  if (!windows) {
    if (shortDir) await prepareSocketDir(dirname(address));
    else {
      await mkdir(dirname(address), { recursive: true, mode: 0o700 });
      await chmod(dirname(address), 0o700);
    }
    await rm(address, { force: true });
  }
  const handlers = new Map<string, EntranceHandler>();
  const tokens = new Map<string, string>();
  const clients = new Set<Socket>();
  let closed = false;
  handlers.set("meta.skill", async () => options.skill());
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    socket.on("error", () => {});
    let pending = Buffer.alloc(0), oversized = false;
    const respond = (value: unknown) => { if (!socket.destroyed) socket.write(`${JSON.stringify(value)}\n`); };
    const dispatch = async (line: Buffer) => {
      let id: string | number | null = null;
      try {
        let request: unknown;
        try { request = JSON.parse(line.toString("utf8")); } catch { throw new EntranceError("BAD_REQUEST", "请求必须是 JSON。"); }
        if (!request || typeof request !== "object" || Array.isArray(request)) throw new EntranceError("BAD_REQUEST", "请求格式不正确。");
        const req = request as Record<string, unknown>;
        if (typeof req.id === "string" || typeof req.id === "number") id = req.id;
        if (id === null || typeof req.method !== "string" || !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(req.method)) throw new EntranceError("BAD_REQUEST", "请求编号或方法名不正确。");
        let caller: EntranceCaller = { kind: "user" };
        if (req.token !== undefined) {
          const sessionId = typeof req.token === "string" ? tokens.get(req.token) : undefined;
          if (!sessionId) throw new EntranceError("INVALID_TOKEN", "口令无效或已作废。");
          caller = { kind: "member", sessionId };
        }
        const handler = handlers.get(req.method);
        if (!handler) throw new EntranceError("UNKNOWN_METHOD", `未知方法：${req.method}`);
        respond({ id, ok: true, result: (await handler(req.params, caller)) ?? null });
      } catch (error) {
        if (!(error instanceof EntranceError)) options.onError?.(error);
        respond({ id, ok: false, error: error instanceof EntranceError ? { code: error.code, message: error.message } : { code: "INTERNAL", message: "ActSpace 处理请求时出错。" } });
      }
    };
    socket.on("data", (chunk: Buffer) => {
      if (oversized) return;
      pending = Buffer.concat([pending, chunk]);
      let newline: number;
      while ((newline = pending.indexOf(10)) !== -1) {
        if (newline > 1024 * 1024) break;
        const line = pending.subarray(0, newline);
        pending = pending.subarray(newline + 1);
        void dispatch(line);
      }
      if (pending.length > 1024 * 1024) {
        oversized = true;
        socket.end(`${JSON.stringify({ id: null, ok: false, error: { code: "REQUEST_TOO_LARGE", message: "请求超过 1 MB。" } })}\n`);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => { server.removeListener("error", reject); resolve(); });
  });
  try { if (!windows) await chmod(address, 0o600); } catch (error) { await new Promise<void>(resolve => server.close(() => resolve())); throw error; }
  server.on("error", (error) => options.onError?.(error));
  return {
    address, cliBinDir: options.cliBinDir ?? findCliBinDir(),
    register(method, handler) {
      if (closed) throw new Error("Local entrance is closed.");
      if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(method)) throw new Error(`Invalid entrance method: ${method}`);
      if (handlers.has(method)) throw new Error(`Entrance method already registered: ${method}`);
      handlers.set(method, handler);
      return () => { if (handlers.get(method) === handler) handlers.delete(method); };
    },
    issueToken(sessionId) {
      if (closed || !sessionId) throw new Error("Cannot issue entrance token.");
      const token = randomBytes(32).toString("base64url");
      tokens.set(token, sessionId);
      return { token, revoke: () => { tokens.delete(token); } };
    },
    async close() {
      if (closed) return;
      closed = true;
      tokens.clear(); handlers.clear();
      for (const socket of clients) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      if (!windows) await rm(address, { force: true });
      if (shortDir) await rm(dirname(address), { recursive: true, force: true });
    },
  };
}
