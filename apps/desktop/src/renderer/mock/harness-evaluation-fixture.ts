import {
  maskCredential,
  type EvaluationCloudProvider,
  type EvaluationEnvironmentStatus,
  type EvaluationHarborInstallInput,
  type EvaluationHarborInstallResult,
  type EvaluationHarborStatus,
  type EvaluationPlace,
  type EvaluationProviderConnectInput,
  type EvaluationProviderResult,
} from "@actspace/shared";

/**
 * 「评估环境」的示例后端：本机 Docker 的状态、Harbor 的安装、两家云端的连接，节奏照真实的来（装 Harbor 约 2 秒、验证约 1 秒）。
 * 地址栏参数只在这里读：`&docker=down|none`、`&harbor=none|installing|outdated|failed|unavailable`（不填是已安装 0.20.0）、
 * `&install=fail`（点安装后过 2 秒变成失败，不填是装好）、`&connected=modal|daytona|both`。
 * Key 以 `bad` 开头会被拒绝，以 `offline` 开头是连不上，其它都能连上。
 */

export type MockEvaluationOptions = {
  /** `down`：Docker 没有运行；`none`：没有安装 Docker。 */
  readonly docker?: "down" | "none";
  /** Harbor 的起始状态；不填是已安装 0.20.0。`installing` 会一直停在安装中。 */
  readonly harbor?: "none" | "installing" | "outdated" | "failed" | "unavailable";
  readonly connected?: "modal" | "daytona" | "both";
  /** `fail`：点安装后过 `installMs` 变成失败。 */
  readonly install?: "fail";
  readonly installMs?: number;
  readonly verifyMs?: number;
};

export function mockEvaluationOptionsFromSearch(search: URLSearchParams): MockEvaluationOptions {
  const docker = search.get("docker");
  const harbor = search.get("harbor");
  const connected = search.get("connected");
  const install = search.get("install");
  return {
    ...(docker === "down" || docker === "none" ? { docker } : {}),
    ...(harbor === "none" || harbor === "installing" || harbor === "outdated" || harbor === "failed" || harbor === "unavailable" ? { harbor } : {}),
    ...(connected === "modal" || connected === "daytona" || connected === "both" ? { connected } : {}),
    ...(install === "fail" ? { install } : {}),
  };
}

type Saved = { connected: boolean; key: string; label?: string; apiUrl?: string };

const NAME: Record<EvaluationCloudProvider, string> = { modal: "Modal", daytona: "Daytona" };
const SECRET: Record<EvaluationCloudProvider, string> = { modal: "Token", daytona: "API Key" };
// 一眼能看出是假的值。
const HARBOR_VERSION = "0.20.0";
const FAILED_TEXT = "error: Failed to fetch: `https://pypi.org/simple/modal/` Connection refused";
const SEEDED: Record<EvaluationCloudProvider, { key: string; apiUrl?: string }> = { modal: { key: "ak-FAKE-0000000000" }, daytona: { key: "dtn_FAKE-0000000000" } };

export function createMockEvaluation(host: { place: () => EvaluationPlace; setPlace: (place: EvaluationPlace) => void }, options: MockEvaluationOptions = {}) {
  const installMs = options.installMs ?? 2000;
  const verifyMs = options.verifyMs ?? 1000;
  const seed = (provider: EvaluationCloudProvider): Saved =>
    options.connected === provider || options.connected === "both"
      ? { connected: true, key: SEEDED[provider].key, label: maskCredential(SEEDED[provider].key) }
      : { connected: false, key: "" };
  const state: Record<EvaluationCloudProvider, Saved> = { modal: seed("modal"), daytona: seed("daytona") };
  const harborStart: Record<NonNullable<MockEvaluationOptions["harbor"]>, EvaluationHarborStatus> = {
    none: { state: "missing" },
    installing: { state: "installing" },
    outdated: { state: "outdated" },
    failed: { state: "failed", error: FAILED_TEXT },
    unavailable: { state: "unavailable" },
  };
  let harbor: EvaluationHarborStatus = options.harbor ? harborStart[options.harbor] : { state: "installed", version: HARBOR_VERSION };

  const view = (provider: EvaluationCloudProvider) => {
    const item = state[provider];
    return {
      connected: item.connected,
      ...(item.connected && item.label ? { label: item.label } : {}),
      ...(item.connected && item.apiUrl ? { apiUrl: item.apiUrl } : {}),
    };
  };
  const status = (): EvaluationEnvironmentStatus => ({
    harbor,
    local: options.docker === "none" ? { ok: false, detail: "没有安装 Docker" } : options.docker === "down" ? { ok: false, detail: "Docker 没有运行" } : { ok: true },
    modal: view("modal"),
    daytona: view("daytona"),
  });
  const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  const fail = (reason: "invalid" | "busy" | "harbor" | "rejected" | "network" | "unavailable", message: string): EvaluationProviderResult => ({ ok: false, reason, message });

  return {
    "harnessEvolution.checkEnvironment": async () => status(),
    "harnessEvolution.installHarbor": async (input: EvaluationHarborInstallInput): Promise<EvaluationHarborInstallResult> => {
      const proxy = input.proxyUrl?.trim() ?? "";
      if (proxy && !/^https?:\/\//i.test(proxy)) return { ok: false, reason: "invalid", message: "代理地址要以 http:// 或 https:// 开头。" };
      if (harbor.state === "installing") return { ok: false, reason: "busy", message: "Harbor 还在安装，稍后再试。" };
      if (harbor.state === "unavailable") return { ok: false, reason: "unavailable", message: "这台机器上没有随应用的 uv。" };
      harbor = { state: "installing" };
      setTimeout(() => {
        harbor = options.install === "fail" ? { state: "failed", error: FAILED_TEXT } : { state: "installed", version: HARBOR_VERSION };
      }, installMs);
      return { ok: true, status: status() };
    },
    "harnessEvolution.connectEvaluationProvider": async (input: EvaluationProviderConnectInput): Promise<EvaluationProviderResult> => {
      const provider = input.provider;
      const saved = state[provider];
      const given = input.provider === "modal" ? input.tokenId ?? "" : input.apiKey ?? "";
      const secret = input.provider === "modal" ? input.tokenSecret ?? "" : "";
      if (provider === "modal" && !saved.connected && !(given && secret)) return fail("invalid", "请填写 Token ID 和 Token Secret。");
      if (provider === "daytona" && !saved.connected && !given) return fail("invalid", "请填写 API Key。");
      if (harbor.state === "installing") return fail("busy", "Harbor 还在安装，稍后再试。");
      if (harbor.state !== "installed") return fail("harbor", "先安装 Harbor。");
      await wait(verifyMs);
      const key = given || saved.key;
      if (key.startsWith("bad")) return fail("rejected", `${NAME[provider]} 没有接受这个 ${SECRET[provider]}。`);
      if (key.startsWith("offline")) return fail("network", `连不上 ${NAME[provider]}，请检查网络后重试。`);
      const first = !saved.connected;
      const apiUrl = input.provider === "daytona" && input.apiUrl !== undefined ? input.apiUrl.trim().replace(/\/$/, "") : saved.apiUrl;
      state[provider] = { ...saved, connected: true, key, label: maskCredential(key), ...(apiUrl ? { apiUrl } : {}) };
      if (!apiUrl) delete state[provider].apiUrl;
      if (first) host.setPlace(provider);
      return { ok: true, status: status(), ...(first ? { newlyConnected: true } : {}) };
    },
    "harnessEvolution.disconnectEvaluationProvider": async ({ provider }: { provider: EvaluationCloudProvider }): Promise<EvaluationProviderResult> => {
      if (harbor.state === "installing") return fail("busy", "Harbor 还在安装，稍后再试。");
      state[provider] = { connected: false, key: "" };
      if (host.place() === provider) host.setPlace("local");
      return { ok: true, status: status() };
    },
  };
}
