import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvaluationCredentials, EvaluationCredentialsPort } from "@actspace/shared";
import { createEvaluationProviders } from "../components.js";

const MODAL = { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" };
const DAYTONA_KEY = "dtn_fake_000000000";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** 假的命令都放在临时 PATH 里，状态用目录里的文件表示，测试里创建或删除文件就能改变「机器上有什么」。 */
async function fixture(options: { have?: readonly string[]; commands?: readonly string[]; credentials?: EvaluationCredentials; port?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "components-")); roots.push(root);
  const bin = join(root, "bin"); await mkdir(bin);
  const script = async (name: string, body: string) => { await writeFile(join(bin, name), `#!/bin/sh\n${body}`); await chmod(join(bin, name), 0o755); };
  const commands = options.commands ?? ["python3", "harbor", "docker", "uv"];
  if (commands.includes("python3")) await script("python3", `D="$FIXTURE_DIR"
if [ "$1" = "-c" ]; then
  echo probe >> "$D/probes"
  case "$3" in
    *_HAS_MODAL*) [ -f "$D/has-modal" ];;
    *_HAS_DAYTONA*) [ -f "$D/has-daytona" ];;
    *_Client.verify*) printf '%s\\n' "$@" > "$D/verify-args"; echo "$MODAL_TOKEN_ID|$MODAL_TOKEN_SECRET" > "$D/verify-env"; exit "\${FIXTURE_VERIFY:-0}";;
    *api-keys/current*) printf '%s\\n' "$@" > "$D/verify-args"; echo "$DAYTONA_API_KEY|$DAYTONA_API_URL" > "$D/verify-env"; exit "\${FIXTURE_VERIFY:-0}";;
    *) exit 1;;
  esac
  exit $?
fi
echo probe >> "$D/probes"
if [ -f "$D/old-python" ]; then echo "Python 3.11.9"; else echo "Python 3.13.0"; fi
`);
  if (commands.includes("harbor")) await script("harbor", 'echo probe >> "$FIXTURE_DIR/probes"\necho 0.20.0\n');
  if (commands.includes("docker")) await script("docker", 'echo probe >> "$FIXTURE_DIR/probes"\nif [ -f "$FIXTURE_DIR/docker-down" ]; then exit 1; fi\necho 29.3.1\n');
  if (commands.includes("uv")) await script("uv", `D="$FIXTURE_DIR"
if [ "$1" = "--version" ] && [ -f "$D/uv-broken" ]; then exit 1; fi
if [ "$1" = "--version" ]; then echo "uv 0.9.0"; exit 0; fi
echo x >> "$D/uv-count"
printf '%s\\n' "$@" > "$D/uv-args"
echo started > "$D/uv-started"
while [ -f "$D/uv-hang" ] && [ ! -f "$D/uv-release" ]; do sleep 0.05; done
if [ -f "$D/uv-fail" ]; then echo "resolving..."; echo "error: no solution found for ak-FAKE-0000000000"; echo; exit 2; fi
case "$4" in *modal*) : > "$D/has-modal";; esac
case "$4" in *daytona*) : > "$D/has-daytona";; esac
exit 0
`);
  await symlink("/bin/sleep", join(bin, "sleep"));
  for (const name of options.have ?? []) await writeFile(join(root, name), "");
  const store: { value: EvaluationCredentials } = { value: options.credentials ?? {} };
  const port: EvaluationCredentialsPort & { saved: EvaluationCredentials[] } = {
    saved: [],
    read: async () => store.value,
    save: async next => { port.saved.push(next); store.value = { ...store.value, ...next }; },
    clear: async provider => { const { [provider]: _removed, ...rest } = store.value; store.value = rest; },
  };
  const env: NodeJS.ProcessEnv = { PATH: bin, HOME: root, FIXTURE_DIR: root };
  let running = false;
  const providers = createEvaluationProviders({ env, credentials: () => options.port === false ? undefined : port, busy: () => running });
  return {
    root, env, port, store, providers,
    setBusy: (value: boolean) => { running = value; },
    read: (name: string) => readFile(join(root, name), "utf8"),
    probes: async () => (await readFile(join(root, "probes"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
    touch: (name: string) => writeFile(join(root, name), ""),
    release: () => writeFile(join(root, "uv-release"), ""),
    finishInstall: () => vi.waitFor(() => expect(providers.installing()).toBe(false), { timeout: 5000 }),
  };
}

describe("环境状态", () => {
  it("什么都有：基础、Docker、两家组件都可用，没有连接", async () => {
    const f = await fixture({ have: ["has-modal", "has-daytona"] });
    expect(await f.providers.status()).toEqual({
      base: { ok: true }, local: { ok: true },
      modal: { connected: false, component: "installed" }, daytona: { connected: false, component: "installed" },
    });
  });

  it("缺 Python、缺 Harbor 时说明缺什么，两家组件一律是 missing", async () => {
    const old = await fixture({ have: ["old-python", "has-modal"] });
    expect(await old.providers.status()).toMatchObject({ base: { ok: false, detail: "没有找到 Python 3.12 以上" }, modal: { component: "missing" }, daytona: { component: "missing" } });
    const noHarbor = await fixture({ have: ["has-modal"], commands: ["python3", "docker", "uv"] });
    expect(await noHarbor.providers.status()).toMatchObject({ base: { ok: false, detail: "没有找到 Harbor" }, modal: { component: "missing" }, daytona: { component: "missing" } });
  });

  it("没有 docker 命令和 docker info 失败是两种文字", async () => {
    const none = await fixture({ commands: ["python3", "harbor", "uv"] });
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

describe("安装组件", () => {
  it("有评估在跑 → busy；没有 uv → component；缺基础 → component", async () => {
    const f = await fixture();
    f.setBusy(true);
    expect(await f.providers.install("modal")).toEqual({ ok: false, reason: "busy", message: "正在评估，结束后再试。" });
    f.setBusy(false);
    const noUv = await fixture({ commands: ["python3", "harbor", "docker"] });
    expect(await noUv.providers.install("modal")).toEqual({ ok: false, reason: "component", message: "没有找到 uv，无法安装 Modal 组件。" });
    const noHarbor = await fixture({ commands: ["python3", "docker", "uv"] });
    expect(await noHarbor.providers.install("daytona")).toEqual({ ok: false, reason: "component", message: "没有找到 Harbor。" });
  });

  it("已经装好就直接返回，不调 uv", async () => {
    const f = await fixture({ have: ["has-modal"] });
    expect(await f.providers.install("modal")).toMatchObject({ ok: true, status: { modal: { component: "installed" } } });
    await expect(f.read("uv-started")).rejects.toThrow();
  });

  it("开始后立刻返回，这一家是 installing，此时 status 不再探测；uv 收到钉住版本的参数", async () => {
    const f = await fixture({ have: ["uv-hang"], credentials: { modal: MODAL } });
    const result = await f.providers.install("modal");
    expect(result).toMatchObject({ ok: true, status: { modal: { component: "installing", connected: true } } });
    expect(f.providers.installing()).toBe(true);
    await vi.waitFor(async () => expect(await f.read("uv-started")).toContain("started"));
    expect((await f.read("uv-args")).trim().split("\n")).toEqual(["tool", "install", "--force", "harbor[modal]==0.20.0", "--with", "modal[api-proxy-support]"]);
    const before = await f.probes();
    expect(await f.providers.status()).toMatchObject({ modal: { component: "installing" }, daytona: { component: "missing" } });
    expect(await f.probes()).toBe(before);
    await f.release();
    await f.finishInstall();
    expect(await f.providers.status()).toMatchObject({ modal: { component: "installed" } });
  });

  it("另一家已经装好时，参数里两家都有", async () => {
    const f = await fixture({ have: ["has-daytona"] });
    await f.providers.install("modal");
    await f.finishInstall();
    expect((await f.read("uv-args")).trim().split("\n")).toEqual(["tool", "install", "--force", "harbor[modal,daytona]==0.20.0", "--with", "modal[api-proxy-support]", "--with", "daytona<2"]);
  });

  it("uv 失败后状态是 failed，原因取最后一行非空内容并去掉密钥；再装一次会清掉失败", async () => {
    const f = await fixture({ have: ["uv-fail"], credentials: { modal: MODAL } });
    await f.providers.install("modal");
    await f.finishInstall();
    const status = await f.providers.status();
    expect(status.modal.component).toBe("failed");
    expect(status.modal.componentError).toMatch(/^安装 Modal 组件失败：error: no solution found for /);
    expect(JSON.stringify(status)).not.toContain(MODAL.tokenId);
    expect(status.daytona.component).toBe("missing");
    await rm(join(f.root, "uv-fail"));
    await f.providers.install("modal");
    await f.finishInstall();
    expect((await f.providers.status()).modal).toMatchObject({ component: "installed" });
  });

  it("同时发起两次安装：只有一次真正跑 uv，另一次是 busy", async () => {
    const f = await fixture({ have: ["uv-hang"] });
    const first = f.providers.install("modal");
    const second = f.providers.install("daytona");
    expect(f.providers.installing()).toBe(true);
    expect(await second).toEqual({ ok: false, reason: "busy", message: "组件还在安装，稍后再试。" });
    expect(await first).toMatchObject({ ok: true, status: { modal: { component: "installing" } } });
    await vi.waitFor(async () => expect(await f.read("uv-count")).toBe("x\n"));
    await f.release();
    await f.finishInstall();
    expect(await f.read("uv-count")).toBe("x\n");
  });

  it("准备阶段连接、断开也是 busy，没有 uv 提前返回后恢复，之后还能再装", async () => {
    const f = await fixture({ have: ["uv-broken"], credentials: { modal: MODAL } });
    const pending = f.providers.install("modal");
    const busy = { ok: false, reason: "busy", message: "组件还在安装，稍后再试。" };
    expect(await f.providers.connect({ provider: "modal" })).toEqual(busy);
    expect(await f.providers.disconnect("modal")).toEqual(busy);
    expect(await pending).toEqual({ ok: false, reason: "component", message: "没有找到 uv，无法安装 Modal 组件。" });
    expect(f.providers.installing()).toBe(false);
    expect((await f.providers.status()).modal.component).toBe("missing");
    await rm(join(f.root, "uv-broken"));
    expect(await f.providers.install("modal")).toMatchObject({ ok: true, status: { modal: { component: "installing" } } });
    await f.finishInstall();
    expect((await f.providers.status()).modal.component).toBe("installed");
  });

  it("安装中再点安装、连接、断开都是 busy", async () => {
    const f = await fixture({ have: ["uv-hang"], credentials: { modal: MODAL } });
    await f.providers.install("daytona");
    const busy = { ok: false, reason: "busy", message: "组件还在安装，稍后再试。" };
    expect(await f.providers.install("modal")).toEqual(busy);
    expect(await f.providers.connect({ provider: "modal" })).toEqual(busy);
    expect(await f.providers.disconnect("modal")).toEqual(busy);
    await f.release();
    await f.finishInstall();
  });
});

describe("连接", () => {
  it("没填且没存过、Modal 只填一个、地址不对 → invalid，都不写入", async () => {
    const f = await fixture({ have: ["has-modal", "has-daytona"] });
    expect(await f.providers.connect({ provider: "modal" })).toEqual({ ok: false, reason: "invalid", message: "请填写 Token ID 和 Token Secret。" });
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId })).toMatchObject({ ok: false, reason: "invalid", message: "请填写 Token ID 和 Token Secret。" });
    expect(await f.providers.connect({ provider: "daytona", apiKey: "  " })).toEqual({ ok: false, reason: "invalid", message: "请填写 API Key。" });
    expect(await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY, apiUrl: "ftp://x" })).toEqual({ ok: false, reason: "invalid", message: "API 地址要以 http:// 或 https:// 开头。" });
    expect(f.port.saved).toEqual([]);
  });

  it("没有端口 → unavailable", async () => {
    const f = await fixture({ port: false, have: ["has-modal"] });
    const unavailable = { ok: false, reason: "unavailable", message: "评估服务不可用。" };
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret })).toEqual(unavailable);
    expect(await f.providers.disconnect("modal")).toEqual(unavailable);
  });

  it("缺组件 → component，不验证", async () => {
    const f = await fixture({ have: ["has-daytona"] });
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret })).toEqual({ ok: false, reason: "component", message: "缺少 Modal 组件。" });
    await expect(f.read("verify-args")).rejects.toThrow();
  });

  it.each([["3", "rejected", "Modal 没有接受这个 Token。"], ["4", "network", "连不上 Modal，请检查网络后重试。"], ["1", "network", "连不上 Modal，请检查网络后重试。"]])("验证退出码 %s → %s，不写入端口", async (code, reason, message) => {
    const f = await fixture({ have: ["has-modal"] });
    f.env.FIXTURE_VERIFY = code;
    expect(await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret })).toEqual({ ok: false, reason, message });
    expect(f.port.saved).toEqual([]);
  });

  it("Daytona 被拒绝的文字", async () => {
    const f = await fixture({ have: ["has-daytona"] });
    f.env.FIXTURE_VERIFY = "3";
    expect(await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY })).toEqual({ ok: false, reason: "rejected", message: "Daytona 没有接受这个 API Key。" });
  });

  it("通过 → 写入端口、newlyConnected；再连一次不带；留空沿用已保存的值", async () => {
    const f = await fixture({ have: ["has-modal"] });
    const first = await f.providers.connect({ provider: "modal", tokenId: `  ${MODAL.tokenId} `, tokenSecret: MODAL.tokenSecret });
    expect(first).toMatchObject({ ok: true, newlyConnected: true, status: { modal: { connected: true, label: "ak-F…0000", component: "installed" } } });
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
    const f = await fixture({ have: ["has-modal", "has-daytona"] });
    await f.providers.connect({ provider: "modal", tokenId: MODAL.tokenId, tokenSecret: MODAL.tokenSecret });
    expect(await f.read("verify-env")).toBe(`${MODAL.tokenId}|${MODAL.tokenSecret}\n`);
    expect(await f.read("verify-args")).not.toMatch(/ak-FAKE|as-FAKE/);
    await f.providers.connect({ provider: "daytona", apiKey: DAYTONA_KEY, apiUrl: "https://daytona.example/api" });
    expect(await f.read("verify-env")).toBe(`${DAYTONA_KEY}|https://daytona.example/api\n`);
    expect(await f.read("verify-args")).not.toContain(DAYTONA_KEY);
  });

  it("Daytona 地址去掉结尾的 /，传空字符串后地址被清掉，不传则沿用", async () => {
    const f = await fixture({ have: ["has-daytona"] });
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
