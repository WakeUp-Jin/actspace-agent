import {
  maskCredential,
  type EvaluationCloudProvider,
  type EvaluationComponentState,
  type EvaluationEnvironmentStatus,
  type EvaluationPlace,
  type EvaluationProviderConnectInput,
  type EvaluationProviderResult,
} from "@actspace/shared";

/**
 * 「评估环境」的示例后端：本机 Docker 的状态、两家云端的连接与组件安装，节奏照真实的来（装组件约 2 秒、验证约 1 秒）。
 * 地址栏参数只在这里读：`&docker=down|none`、`&base=none`、`&connected=modal|daytona|both`、`&component=failed`。
 * Key 以 `bad` 开头会被拒绝，以 `offline` 开头是连不上，其它都能连上。
 */

export type MockEvaluationOptions = {
  /** `down`：Docker 没有运行；`none`：没有安装 Docker。 */
  readonly docker?: "down" | "none";
  /** `none`：没有找到 Harbor，组件都装不了。 */
  readonly base?: "none";
  readonly connected?: "modal" | "daytona" | "both";
  /** `failed`：装组件会失败。 */
  readonly component?: "failed";
  readonly installMs?: number;
  readonly verifyMs?: number;
};

export function mockEvaluationOptionsFromSearch(search: URLSearchParams): MockEvaluationOptions {
  const docker = search.get("docker");
  const base = search.get("base");
  const connected = search.get("connected");
  const component = search.get("component");
  return {
    ...(docker === "down" || docker === "none" ? { docker } : {}),
    ...(base === "none" ? { base } : {}),
    ...(connected === "modal" || connected === "daytona" || connected === "both" ? { connected } : {}),
    ...(component === "failed" ? { component } : {}),
  };
}

type Saved = { connected: boolean; key: string; label?: string; apiUrl?: string; component: EvaluationComponentState; componentError?: string };

const NAME: Record<EvaluationCloudProvider, string> = { modal: "Modal", daytona: "Daytona" };
const SECRET: Record<EvaluationCloudProvider, string> = { modal: "Token", daytona: "API Key" };
// 一眼能看出是假的值。
const SEEDED: Record<EvaluationCloudProvider, { key: string; apiUrl?: string }> = { modal: { key: "ak-FAKE-0000000000" }, daytona: { key: "dtn_FAKE-0000000000" } };

export function createMockEvaluation(host: { place: () => EvaluationPlace; setPlace: (place: EvaluationPlace) => void }, options: MockEvaluationOptions = {}) {
  const installMs = options.installMs ?? 2000;
  const verifyMs = options.verifyMs ?? 1000;
  const baseOk = options.base !== "none";
  const seed = (provider: EvaluationCloudProvider): Saved => {
    const on = baseOk && (options.connected === provider || options.connected === "both");
    return on
      ? { connected: true, key: SEEDED[provider].key, label: maskCredential(SEEDED[provider].key), component: "installed" }
      : { connected: false, key: "", component: "missing" };
  };
  const state: Record<EvaluationCloudProvider, Saved> = { modal: seed("modal"), daytona: seed("daytona") };

  const view = (provider: EvaluationCloudProvider) => {
    const item = state[provider];
    return {
      connected: item.connected,
      component: baseOk ? item.component : ("missing" as const),
      ...(item.connected && item.label ? { label: item.label } : {}),
      ...(item.connected && item.apiUrl ? { apiUrl: item.apiUrl } : {}),
      ...(item.component === "failed" && item.componentError ? { componentError: item.componentError } : {}),
    };
  };
  const status = (): EvaluationEnvironmentStatus => ({
    base: baseOk ? { ok: true } : { ok: false, detail: "没有找到 Harbor" },
    local: options.docker === "none" ? { ok: false, detail: "没有安装 Docker" } : options.docker === "down" ? { ok: false, detail: "Docker 没有运行" } : { ok: true },
    modal: view("modal"),
    daytona: view("daytona"),
  });
  const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  const fail = (reason: "invalid" | "busy" | "component" | "rejected" | "network" | "unavailable", message: string): EvaluationProviderResult => ({ ok: false, reason, message });

  return {
    "harnessEvolution.checkEnvironment": async () => status(),
    "harnessEvolution.installEvaluationComponent": async ({ provider }: { provider: EvaluationCloudProvider }): Promise<EvaluationProviderResult> => {
      if (!baseOk) return fail("component", "没有找到 Harbor。");
      state[provider] = { ...state[provider], component: "installing" };
      setTimeout(() => {
        state[provider] = options.component === "failed"
          ? { ...state[provider], component: "failed", componentError: `安装 ${NAME[provider]} 组件失败：No solution found when resolving dependencies` }
          : { ...state[provider], component: "installed" };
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
      if (saved.component === "installing") return fail("busy", "组件还在安装，稍后再试。");
      if (saved.component !== "installed" || !baseOk) return fail("component", `缺少 ${NAME[provider]} 组件。`);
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
      state[provider] = { connected: false, key: "", component: state[provider].component };
      if (host.place() === provider) host.setPlace("local");
      return { ok: true, status: status() };
    },
  };
}
