import "./node-commands.js";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvaluationCredentials, EvaluationCredentialsPort } from "@actspace/shared";
import { createEvaluationProviders } from "../components.js";
import { harborBin, installFakeHarbor, manifestDigest } from "./harbor-fixture.js";

const MODAL = { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" };
const DAYTONA_KEY = "dtn_fake_000000000";
const PROXY = "http://user:pw-FAKE@127.0.0.1:7897";
const HARBOR = 'console.log("0.20.0");';
const PYTHON = String.raw`
const fs = require("node:fs");
const dir = process.env.FIXTURE_DIR;
const args = process.argv.slice(2);
if (args[0] !== "-P" || args[1] !== "-c") process.exit(1);
const code = args[2];
if (code.includes("importlib.metadata")) { console.log("0.20.0"); process.exit(0); }
const env = process.env;
const values = code.includes("_Client.verify") ? [env.MODAL_TOKEN_ID, env.MODAL_TOKEN_SECRET]
  : code.includes("api-keys/current") ? [env.DAYTONA_API_KEY, env.DAYTONA_API_URL] : null;
if (!values) process.exit(1);
fs.writeFileSync(dir + "/verify-args", args.join("\n"));
fs.writeFileSync(dir + "/verify-env", values.join("|") + "\n");
process.exit(Number(env.FIXTURE_VERIFY || 0));
`;

const UV = String.raw`
const fs = require("node:fs");
const dir = process.env.FIXTURE_DIR;
const args = process.argv.slice(2);
if (args[0] === "venv") {
  fs.appendFileSync(dir + "/uv-count", "x\n");
  fs.writeFileSync(dir + "/uv-venv-args", args.join("\n"));
  fs.writeFileSync(dir + "/uv-env", Object.entries(process.env).map(([key, value]) => key + "=" + value + "\n").join(""));
  fs.writeFileSync(dir + "/uv-started", "started");
  const win = process.platform === "win32";
  const bin = args[1] + (win ? "/Scripts" : "/bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ["python", "harbor"]) fs.copyFileSync(dir + "/fake-" + name, bin + "/" + name + (win ? ".exe" : ""));
} else if (args[0] === "pip") {
  fs.writeFileSync(dir + "/uv-args", args.join("\n"));
  while (fs.existsSync(dir + "/uv-hang") && !fs.existsSync(dir + "/uv-release")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  if (fs.existsSync(dir + "/uv-fail")) {
    console.log("resolving...\nerror: no solution found via " + process.env.HTTPS_PROXY + " for ak-FAKE-0000000000\n");
    process.exit(2);
  }
} else process.exit(1);
`;

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** 假的命令都放在临时目录里，用目录里的标记文件控制假 uv 的行为；uv 只经 ACTSPACE_UV_PATH 指过去，docker 在临时 PATH 里。 */
async function fixture(options: { have?: readonly string[]; uv?: boolean; installed?: boolean; credentials?: EvaluationCredentials; port?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const root = await mkdtemp(join(tmpdir(), "components-")); roots.push(root);
  const bin = join(root, "bin"); await mkdir(bin);
  await writeFile(join(bin, "docker.cjs"), 'const fs = require("node:fs"); const dir = process.env.FIXTURE_DIR; fs.appendFileSync(dir + "/probes", "probe\\n"); if (fs.existsSync(dir + "/docker-down")) process.exit(1); console.log("29.3.1");');
  await writeFile(join(root, "fake-harbor"), HARBOR);
  await writeFile(join(root, "fake-python"), PYTHON);
  await writeFile(join(root, "uv"), UV);
  for (const name of options.have ?? []) await writeFile(join(root, name), "");
  // 目录名带空格，路径没处理好的话装不了。
  const dataRoot = join(root, "data root"); await mkdir(dataRoot);
  const store: { value: EvaluationCredentials } = { value: options.credentials ?? {} };
  const port: EvaluationCredentialsPort & { saved: EvaluationCredentials[] } = {
    saved: [],
    read: async () => store.value,
    save: async next => { port.saved.push(next); store.value = { ...store.value, ...next }; },
    clear: async provider => { const { [provider]: _removed, ...rest } = store.value; store.value = rest; },
  };
  const env: NodeJS.ProcessEnv = { FIXTURE_BIN: bin, PATH: bin, HOME: root, FIXTURE_DIR: root, ...(options.uv === false ? { ACTSPACE_UV_PATH: join(root, "no-uv") } : { ACTSPACE_UV_PATH: join(root, "uv") }), ...options.env };
  if (options.installed) await installFakeHarbor(dataRoot, { harbor: HARBOR, python: PYTHON });
  let running = false;
  const providers = createEvaluationProviders({ dataRoot, env, credentials: () => options.port === false ? undefined : port, busy: () => running });
  return {
    root, dataRoot, env, port, store, providers,
    setBusy: (value: boolean) => { running = value; },
    read: (name: string) => readFile(join(root, name), "utf8"),
    probes: async () => (await readFile(join(root, "probes"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
    touch: (name: string) => writeFile(join(root, name), ""),
    release: () => writeFile(join(root, "uv-release"), ""),
    finishInstall: () => vi.waitFor(() => expect(providers.installing()).toBe(false), { timeout: 5000 }),
  };
}

describe("环境状态", () => {
  it("什么都有：Harbor 装好、Docker 可用，没有连接", async () => {
    const f = await fixture({ installed: true });
    expect(await f.providers.status()).toEqual({
      harbor: { state: "installed", version: "0.20.0" }, local: { ok: true },
      modal: { connected: false }, daytona: { connected: false },
    });
  });

  it("没装时是 missing；没有随应用的 uv 时是 unavailable", async () => {
    expect((await (await fixture()).providers.status()).harbor).toEqual({ state: "missing" });
    expect((await (await fixture({ uv: false })).providers.status()).harbor).toEqual({ state: "unavailable" });
  });

  it("没有 docker 命令和 docker info 失败是两种文字", async () => {
    const none = await fixture(); await rm(join(none.root, "bin/docker.cjs"));
    expect((await none.providers.status()).local).toEqual({ ok: false, detail: "没有安装 Docker" });
    const down = await fixture({ have: ["docker-down"] });
    expect((await down.providers.status()).local).toEqual({ ok: false, detail: "Docker 没有运行" });
  });

  it("已连接时 label 是遮盖过的写法，返回值里搜不到明文", async () => {
    const f = await fixture({ credentials: { modal: MODAL, daytona: { apiKey: DAYTONA_KEY, apiUrl: "https://daytona.example/api" } } });
    const status = await f.providers.status();
    expect(status.modal).toMatchObject({ connected: true, label: "ak-F…0000" });
    expect(status.modal.apiUrl).toBeUndefined();
    expect(status.daytona).toMatchObject({ connected: true, label: "dtn_…0000", apiUrl: "https://daytona.example/api" });
    const text = JSON.stringify(status);
    for (const secret of [MODAL.tokenId, MODAL.tokenSecret, DAYTONA_KEY]) expect(text).not.toContain(secret);
  });

  it("没有端口时两家都显示没连接", async () => {
    const f = await fixture({ port: false, credentials: { modal: MODAL } });
    expect((await f.providers.status()).modal.connected).toBe(false);
  });
});

describe("安装 Harbor", () => {
  it("有评估在跑 → busy；没有 uv → unavailable；代理地址格式错 → invalid，都没调 uv", async () => {
    const f = await fixture();
    f.setBusy(true);
    expect(await f.providers.installHarbor({})).toEqual({ ok: false, reason: "busy", message: "正在评估，结束后再试。" });
    f.setBusy(false);
    expect(await f.providers.installHarbor({ proxyUrl: "ftp://x" })).toEqual({ ok: false, reason: "invalid", message: "代理地址要以 http:// 或 https:// 开头。" });
    const noUv = await fixture({ uv: false });
    expect(await noUv.providers.installHarbor({})).toEqual({ ok: false, reason: "unavailable", message: "这台机器上没有随应用的 uv。" });
    await expect(f.read("uv-started")).rejects.toThrow();
    expect(await f.providers.status()).toMatchObject({ harbor: { state: "missing" } });
  });

  it("已经装好就直接返回，不调 uv", async () => {
    const f = await fixture({ installed: true });
    expect(await f.providers.installHarbor({})).toMatchObject({ ok: true, status: { harbor: { state: "installed", version: "0.20.0" } } });
    await expect(f.read("uv-started")).rejects.toThrow();
  });

  it("开始后立刻返回 installing，此时 status 不再探测；装完是 installed 0.20.0，并有 ready 文件", async () => {
    const f = await fixture({ have: ["uv-hang"] });
    const result = await f.providers.installHarbor({});
    expect(result).toMatchObject({ ok: true, status: { harbor: { state: "installing" } } });
    expect(f.providers.installing()).toBe(true);
    await vi.waitFor(async () => expect(await f.read("uv-args")).toContain("--require-hashes"));
    const before = await f.probes();
    expect(await f.providers.status()).toMatchObject({ harbor: { state: "installing" } });
    expect(await f.probes()).toBe(before);
    await f.release();
    await f.finishInstall();
    expect(await f.providers.status()).toMatchObject({ harbor: { state: "installed", version: "0.20.0" } });
    const digest = await manifestDigest();
    const target = join(f.dataRoot, "runtime/harbor", digest);
    expect(JSON.parse(await readFile(join(target, "actspace-ready.json"), "utf8"))).toMatchObject({ digest, harborVersion: "0.20.0" });
    expect((await f.read("uv-venv-args")).trim().split("\n")).toEqual(["venv", target, "--python", "3.12", "--managed-python"]);
  });

  it("uv 收到带哈希的清单，Python 装进 runtime/harbor/python，不读配置、不用缓存", async () => {
    const f = await fixture();
    await f.providers.installHarbor({});
    await f.finishInstall();
    const target = join(f.dataRoot, "runtime/harbor", await manifestDigest());
    const args = (await f.read("uv-args")).trim().split("\n");
    expect(args).toEqual(["pip", "install", "--python", harborBin(target, "python"), "--require-hashes", "-r", expect.stringMatching(/harbor[\\/]requirements\.lock$/)]);
    const env = await f.read("uv-env");
    expect(env).toContain(`UV_PYTHON_INSTALL_DIR=${join(f.dataRoot, "runtime/harbor/python")}\n`);
    for (const line of ["UV_NO_CONFIG=1", "UV_NO_CACHE=1", "UV_PYTHON_DOWNLOADS=automatic"]) expect(env).toContain(`${line}\n`);
  });

  it("填了代理时子进程里六个变量都是这个地址；不填时继承外面的", async () => {
    const f = await fixture();
    await f.providers.installHarbor({ proxyUrl: ` ${PROXY} ` });
    await f.finishInstall();
    const env = await f.read("uv-env");
    // Windows environment names are case-insensitive and Node passes only one spelling.
    for (const name of process.platform === "win32" ? ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"] : ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]) expect(env).toContain(`${name}=${PROXY}\n`);
    const inherited = await fixture({ env: { https_proxy: "http://outer.example:1" } });
    await inherited.providers.installHarbor({ proxyUrl: "  " });
    await inherited.finishInstall();
    const outer = await inherited.read("uv-env");
    expect(outer).toContain("https_proxy=http://outer.example:1\n");
    expect(outer).not.toContain("HTTPS_PROXY=");
  });

  it("uv 失败后状态是 failed，原因取最后一行非空内容并去掉代理地址，目标目录已删；再装一次会清掉失败", async () => {
    const f = await fixture({ have: ["uv-fail"] });
    await f.providers.installHarbor({ proxyUrl: PROXY });
    await f.finishInstall();
    const status = await f.providers.status();
    expect(status.harbor).toEqual({ state: "failed", error: "error: no solution found via [已隐藏] for ak-FAKE-0000000000" });
    expect(JSON.stringify(status)).not.toContain("pw-FAKE");
    expect(await readdir(join(f.dataRoot, "runtime/harbor"))).toEqual([]);
    await rm(join(f.root, "uv-fail"));
    await f.providers.installHarbor({});
    await f.finishInstall();
    expect((await f.providers.status()).harbor).toMatchObject({ state: "installed" });
  });

  it("同时发起两次安装：只有一次真正启动 uv，另一次是 busy", async () => {
    const f = await fixture({ have: ["uv-hang"] });
    const first = f.providers.installHarbor({});
    const second = f.providers.installHarbor({});
    expect(f.providers.installing()).toBe(true);
    expect(await second).toEqual({ ok: false, reason: "busy", message: "Harbor 还在安装，稍后再试。" });
    expect(await first).toMatchObject({ ok: true, status: { harbor: { state: "installing" } } });
    await vi.waitFor(async () => expect(await f.read("uv-count")).toBe("x\n"));
    await f.release();
    await f.finishInstall();
    expect(await f.read("uv-count")).toBe("x\n");
  });

  it("安装中再点安装、连接、断开都是 busy", async () => {
    const f = await fixture({ have: ["uv-hang"], credentials: { modal: MODAL } });
    await f.providers.installHarbor({});
    const busy = { ok: false, reason: "busy", message: "Harbor 还在安装，稍后再试。" };
    expect(await f.providers.installHarbor({})).toEqual(busy);
    expect(await f.providers.connect({ provider: "modal" })).toEqual(busy);
    expect(await f.providers.disconnect("modal")).toEqual(busy);
    await f.release();
    await f.finishInstall();
  });

  it("只有旧摘要目录时是 outdated；装新的之后旧目录被删，python 目录保留", async () => {
    const f = await fixture();
    const old = await installFakeHarbor(f.dataRoot, { harbor: HARBOR, digest: "0000000000000000" });
    await mkdir(join(f.dataRoot, "runtime/harbor/python"), { recursive: true });
    await writeFile(join(f.dataRoot, "runtime/harbor/python/keep"), "");
    expect((await f.providers.status()).harbor).toEqual({ state: "outdated" });
    expect(await f.providers.harbor.paths()).toBeUndefined();
    await f.providers.installHarbor({});
    await f.finishInstall();
    expect((await f.providers.status()).harbor).toMatchObject({ state: "installed" });
    await expect(readFile(join(old, "actspace-ready.json"))).rejects.toThrow();
    expect((await readdir(join(f.dataRoot, "runtime/harbor"))).sort()).toEqual([await manifestDigest(), "python"].sort());
    expect(await readFile(join(f.dataRoot, "runtime/harbor/python/keep"), "utf8")).toBe("");
  });
});

describe("连接", () => {
  it("没填且没存过、Modal 只填一个、地址不对 → invalid，都不写入", async () => {
    const f = await fixture({ installed: true });
    expect(await f.providers.connect({ provider: "modal" })).toEqual({ ok: false, reason: "invalid", message: "请填写 Token ID 和 Token Secret。" });
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId })).toMatchObject({ ok: false, reason: "invalid", message: "请填写 Token ID 和 Token Secret。" });
    expect(await f.providers.connect({ provider: "daytona", apiKey: "  " })).toEqual({ ok: false, reason: "invalid", message: "请填写 API Key。" });
    expect(await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY, apiUrl: "ftp://x" })).toEqual({ ok: false, reason: "invalid", message: "API 地址要以 http:// 或 https:// 开头。" });
    expect(f.port.saved).toEqual([]);
  });

  it("没有端口 → unavailable", async () => {
    const f = await fixture({ port: false, installed: true });
    const unavailable = { ok: false, reason: "unavailable", message: "评估服务不可用。" };
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret })).toEqual(unavailable);
    expect(await f.providers.disconnect("modal")).toEqual(unavailable);
  });

  it("Harbor 没装好 → harbor，不验证", async () => {
    const f = await fixture();
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret })).toEqual({ ok: false, reason: "harbor", message: "先安装 Harbor。" });
    await expect(f.read("verify-args")).rejects.toThrow();
  });

  it.each([["3", "rejected", "Modal 没有接受这个 Token。"], ["4", "network", "连不上 Modal，请检查网络后重试。"], ["1", "network", "连不上 Modal，请检查网络后重试。"]])("验证退出码 %s → %s，不写入端口", async (code, reason, message) => {
    const f = await fixture({ installed: true });
    f.env.FIXTURE_VERIFY = code;
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret })).toEqual({ ok: false, reason, message });
    expect(f.port.saved).toEqual([]);
  });

  it("Daytona 被拒绝的文字", async () => {
    const f = await fixture({ installed: true });
    f.env.FIXTURE_VERIFY = "3";
    expect(await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY })).toEqual({ ok: false, reason: "rejected", message: "Daytona 没有接受这个 API Key。" });
  });

  it("通过 → 写入端口、newlyConnected；再连一次不带；留空沿用已保存的值", async () => {
    const f = await fixture({ installed: true });
    const first = await f.providers.connect({ provider: "modal", tokenId: `  ${MODAL.tokenId} `, tokenSecret: MODAL.tokenSecret });
    expect(first).toMatchObject({ ok: true, newlyConnected: true, status: { modal: { connected: true, label: "ak-F…0000" } } });
    expect(f.port.saved).toEqual([{ modal: MODAL }]);
    expect(JSON.stringify(first)).not.toContain(MODAL.tokenSecret);
    const again = await f.providers.connect({ provider: "modal" });
    expect(again).toMatchObject({ ok: true, status: { modal: { connected: true } } });
    expect(again).not.toHaveProperty("newlyConnected");
    expect(await f.read("verify-env")).toBe(`${MODAL.tokenId}|${MODAL.tokenSecret}\n`);
    const replaced = await f.providers.connect({ provider: "modal", tokenId: "ak-FAKE-1111111111", tokenSecret: "as-FAKE-2" });
    expect(replaced).not.toHaveProperty("newlyConnected");
    expect(f.store.value.modal).toEqual({ tokenId: "ak-FAKE-1111111111", tokenSecret: "as-FAKE-2" });
  });

  it("验证子进程的 Key 只在环境变量里，不在参数里", async () => {
    const f = await fixture({ installed: true });
    await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret });
    expect(await f.read("verify-env")).toBe(`${MODAL.tokenId}|${MODAL.tokenSecret}\n`);
    expect(await f.read("verify-args")).not.toMatch(/ak-FAKE|as-FAKE/);
    await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY, apiUrl: "https://daytona.example/api" });
    expect(await f.read("verify-env")).toBe(`${DAYTONA_KEY}|https://daytona.example/api\n`);
    expect(await f.read("verify-args")).not.toContain(DAYTONA_KEY);
  });

  it("Daytona 地址去掉结尾的 /，传空字符串后地址被清掉，不传则沿用", async () => {
    const f = await fixture({ installed: true });
    const first = await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY, apiUrl: "https://daytona.example/api/" });
    expect(first).toMatchObject({ ok: true, newlyConnected: true, status: { daytona: { label: "dtn_…0000", apiUrl: "https://daytona.example/api" } } });
    expect(f.store.value.daytona).toEqual({ apiKey: DAYTONA_KEY, apiUrl: "https://daytona.example/api" });
    await f.providers.connect({ provider: "daytona" });
    expect(f.store.value.daytona?.apiUrl).toBe("https://daytona.example/api");
    const cleared = await f.providers.connect({ provider: "daytona", apiUrl: "" });
    expect(cleared.ok && cleared.status.daytona.apiUrl).toBeUndefined();
    expect(f.store.value.daytona).toEqual({ apiKey: DAYTONA_KEY });
  });
});

describe("断开", () => {
  it("清掉这一家，另一家不动", async () => {
    const f = await fixture({ credentials: { modal: MODAL, daytona: { apiKey: DAYTONA_KEY } } });
    const result = await f.providers.disconnect("modal");
    expect(result).toMatchObject({ ok: true, status: { modal: { connected: false }, daytona: { connected: true } } });
    expect(f.store.value).toEqual({ daytona: { apiKey: DAYTONA_KEY } });
  });
});
