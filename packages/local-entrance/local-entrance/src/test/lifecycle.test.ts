import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createConnection } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntranceError, entranceAddress, findCliBinDir, startLocalEntrance } from "../service.js";
import { apply, LOCAL_ENTRANCE_SERVICE } from "../plugin.js";
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "ee-c-"));
  cleanups.push(() => rm(dataRoot, { recursive: true, force: true }));
  await mkdir(join(dataRoot, "run"));
  await writeFile(join(dataRoot, "run/entrance.sock"), "stale");
  const onError = vi.fn();
  const service = await startLocalEntrance({ dataRoot, skill: () => "manual", onError });
  cleanups.push(() => service.close());
  return { service, dataRoot, onError };
}
function wire(address: string, line: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(address);
    let text = "";
    socket.on("error", reject);
    socket.on("connect", () => socket.write(line));
    socket.on("data", chunk => { text += chunk; if (text.includes("\n")) { socket.destroy(); resolve(JSON.parse(text.split("\n")[0]!)); } });
  });
}
const call = (address: string, method: string, token?: string) => wire(address, JSON.stringify({ id: 1, method, params: {}, ...(token === undefined ? {} : { token }) }) + "\n");
describe("local entrance", () => {
  it("replaces stale sockets, restricts permissions and cleans up on shutdown", async () => {
    const { service, dataRoot } = await fixture();
    if (process.platform !== "win32") {
      expect((await stat(service.address)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(service.address))).mode & 0o777).toBe(0o700);
    }
    const resources = join(dataRoot, "resources");
    const bin = join(resources, "app/actspace-cli/bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "actspace.mjs"), "");
    await writeFile(join(bin, process.platform === "win32" ? "actspace.cmd" : "actspace"), "");
    expect(findCliBinDir(resources)).toBe(bin);
    expect(await call(service.address, "meta.skill")).toEqual({ id: 1, ok: true, result: "manual" });
    await service.close();
    if (process.platform !== "win32") await expect(stat(service.address)).rejects.toThrow();
    expect(() => service.issueToken("x")).toThrow();
  });
  it("validates requests, line byte limits, registrations and public errors", async () => {
    const { service, onError } = await fixture();
    expect((await call(service.address, "no.method")).error.code).toBe("UNKNOWN_METHOD");
    for (const raw of ["broken\n", "[]\n", '{"id":1,"method":"bad_name"}\n']) expect((await wire(service.address, raw)).error.code).toBe("BAD_REQUEST");
    const socket = createConnection(service.address);
    const response = new Promise<any>((resolve, reject) => { let text = ""; socket.on("data", b => { text += b; }); socket.on("end", () => resolve(JSON.parse(text))); socket.on("error", reject); });
    socket.write("é".repeat(600_000));
    expect((await response).error.code).toBe("REQUEST_TOO_LARGE");
    expect(() => service.register("bad", async () => 1)).toThrow();
    const remove = service.register("test.error", async () => { throw new EntranceError("EXPECTED", "expected"); });
    expect(() => service.register("test.error", async () => 1)).toThrow();
    expect((await call(service.address, "test.error")).error).toEqual({ code: "EXPECTED", message: "expected" });
    remove(); remove();
    expect((await call(service.address, "test.error")).error.code).toBe("UNKNOWN_METHOD");
    service.register("test.error", async () => { throw new Error("private details"); });
    expect((await call(service.address, "test.error")).error).toEqual({ code: "INTERNAL", message: "ActSpace 处理请求时出错。" });
    expect(onError).toHaveBeenCalledOnce();
  });
  it("authenticates only live in-memory tokens and handles split UTF-8 lines", async () => {
    const { service } = await fixture();
    service.register("test.caller", async (params, caller) => ({ params, caller }));
    const issued = service.issueToken("session-a");
    expect(Buffer.from(issued.token, "base64url")).toHaveLength(32);
    expect((await call(service.address, "test.caller", issued.token)).result.caller).toEqual({ kind: "member", sessionId: "session-a" });
    expect((await call(service.address, "test.caller")).result.caller).toEqual({ kind: "user" });
    issued.revoke();
    for (const token of [issued.token, "invented", ""]) expect((await call(service.address, "test.caller", token)).error.code).toBe("INVALID_TOKEN");
    const socket = createConnection(service.address);
    const response = new Promise<any>(resolve => socket.once("data", b => { socket.destroy(); resolve(JSON.parse(b.toString())); }));
    const line = Buffer.from(JSON.stringify({ id: "split", method: "test.caller", params: "你好" }) + "\n");
    const offset = line.indexOf(Buffer.from("你好")) + 1;
    socket.write(line.subarray(0, offset)); socket.write(line.subarray(offset));
    expect((await response).result.params).toBe("你好");
  });
  it("publishes one service and closes its socket on plugin disposal", async () => {
    const root = await mkdtemp(join(tmpdir(), "ee-plugin-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    let provided: any;
    const disposers: Array<() => Promise<void>> = [];
    const texts = { get: () => "registered manual" };
    await apply({ get: (id: string) => id === "context.texts" ? texts : { dataRoot: root }, provide: (id: string, value: unknown) => { expect(id).toBe(LOCAL_ENTRANCE_SERVICE.id); provided = value; }, effect: (f: () => any) => disposers.push(f()) } as never);
    expect((await call(provided.address, "meta.skill")).result).toBe("registered manual");
    for (const close of disposers) await close();
    await expect(readFile(provided.address)).rejects.toThrow();
  });
  it.skipIf(process.platform === "win32")("uses a short path under /tmp when the data root makes the socket path too long", async () => {
    const base = await mkdtemp(join(tmpdir(), "ee-long-"));
    const dataRoot = join(base, "x".repeat(120), "data");
    cleanups.push(() => rm(base, { recursive: true, force: true }));
    await mkdir(dataRoot, { recursive: true });
    const address = entranceAddress(dataRoot);
    expect(Buffer.byteLength(address)).toBeLessThan(100);
    expect(address.startsWith("/tmp/actspace-")).toBe(true);
    expect(entranceAddress(dataRoot)).toBe(address);
    expect(entranceAddress(join(base, "x".repeat(120), "other"))).not.toBe(address);
    const service = await startLocalEntrance({ dataRoot, skill: () => "manual" });
    expect(service.address).toBe(address);
    expect((await stat(dirname(address))).mode & 0o777).toBe(0o700);
    expect((await call(address, "meta.skill")).result).toBe("manual");
    await service.close();
    await expect(stat(dirname(address))).rejects.toThrow();
  });
  it.skipIf(process.platform === "win32")("keeps the Host loading when the entrance cannot start: the service exists, commands cannot connect", async () => {
    // 必须命中 run/ 下的 socket。长 TMPDIR 会让服务改走备用地址，绕开下方的故障。
    const root = await mkdtemp("/tmp/ee-down-");
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    // 数据目录的 run 是一个文件：建不出套接字目录。
    await writeFile(join(root, "run"), "not a directory");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let provided: any;
    const disposers: Array<() => Promise<void>> = [];
    try {
      await apply({ get: (id: string) => id === "context.texts" ? { get: () => "manual" } : { dataRoot: root }, provide: (_id: string, value: unknown) => { provided = value; }, effect: (f: () => any) => disposers.push(f()) } as never);
      expect(logged.mock.calls.some(([, error]) => String(error?.message ?? error).includes("没能启动"))).toBe(true);
    } finally { logged.mockRestore(); }
    expect(provided.address).toBe(join(root, "run", "entrance.sock"));
    const remove = provided.register("test.method", async () => 1);
    expect(provided.issueToken("session-a").token).toBeTypeOf("string");
    await expect(call(provided.address, "meta.skill")).rejects.toMatchObject({ code: expect.stringMatching(/ENOENT|ENOTDIR/) });
    remove();
    for (const close of disposers) await close();
  });
  it.skipIf(process.platform === "win32")("does not listen or create run/ in an ephemeral run: the service exists, commands cannot connect", async () => {
    const root = await mkdtemp("/tmp/ee-ephemeral-");
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    let provided: any;
    await apply({ get: (id: string) => id === "context.texts" ? { get: () => "manual" } : { dataRoot: root, ephemeral: true }, provide: (_id: string, value: unknown) => { provided = value; }, effect: (f: () => any) => f() } as never);
    expect(provided.address).toBe(join(root, "run", "entrance.sock"));
    expect(provided.issueToken("session-a").token).toBeTypeOf("string");
    await expect(call(provided.address, "meta.skill")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(root, "run"))).rejects.toThrow();
  });
});
