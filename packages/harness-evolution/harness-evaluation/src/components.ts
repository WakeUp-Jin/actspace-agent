import type {
  EvaluationAbortSignal,
  EvaluationCloudProvider,
  EvaluationCredentials,
  EvaluationCredentialsPort,
  EvaluationEnvironmentStatus,
  EvaluationHarborInstallInput,
  EvaluationHarborInstallResult,
  EvaluationProviderConnectInput,
  EvaluationProviderResult,
  EvaluationProviderStatus,
} from "@actspace/shared";
import { maskCredential } from "@actspace/shared";
import { evaluationEnvironment } from "./environment.js";
import { createHarborInstall } from "./harbor-install.js";
import { runCommand } from "./process.js";
import { PROVIDERS, providerEnv } from "./providers.js";

const PROBE_MS = 15_000;
const VERIFY_MS = 20_000;

type Run = { readonly code: number; readonly stdout: string; readonly missing?: boolean };

const fail = (reason: Extract<EvaluationProviderResult, { ok: false }>["reason"], message: string): EvaluationProviderResult => ({ ok: false, reason, message });
const BUSY_INSTALLING = (): EvaluationProviderResult => fail("busy", "Harbor 还在安装，稍后再试。");
const UNAVAILABLE = (): EvaluationProviderResult => fail("unavailable", "评估服务不可用。");

/** 评估环境的状态、应用自己的 Harbor 的安装，以及云端登录信息的连接和断开。状态都在内存里，Host 重启就没了。 */
export function createEvaluationProviders(options: {
  dataRoot: string;
  env: NodeJS.ProcessEnv;
  lifetime?: EvaluationAbortSignal;
  credentials: () => EvaluationCredentialsPort | undefined;
  /** 有评估正在跑。 */
  busy: () => boolean;
}) {
  const harbor = createHarborInstall({ dataRoot: options.dataRoot, env: options.env, lifetime: options.lifetime, busy: options.busy });
  let cached: EvaluationEnvironmentStatus | undefined;
  // 代理已经规整成 HTTP，七个云端变量已删。
  const baseEnv = () => evaluationEnvironment(options.env).env;

  /** 不抛错：超时、被中止、命令不存在都按失败返回。 */
  async function run(command: string, args: readonly string[], timeoutMs: number, extra?: { env?: NodeJS.ProcessEnv; secrets?: readonly string[] }): Promise<Run & { timedOut?: boolean }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs); timer.unref();
    const abort = () => controller.abort();
    options.lifetime?.addEventListener("abort", abort, { once: true });
    if (options.lifetime?.aborted) controller.abort();
    try {
      const result = await runCommand(command, args, { env: extra?.env ?? baseEnv(), signal: controller.signal, secrets: extra?.secrets });
      return result;
    } catch (error) {
      return { code: -1, stdout: "", missing: (error as NodeJS.ErrnoException).code === "ENOENT", timedOut };
    } finally {
      clearTimeout(timer);
      options.lifetime?.removeEventListener("abort", abort);
    }
  }

  async function readCredentials(): Promise<EvaluationCredentials> {
    try { return (await options.credentials()?.read()) ?? {}; } catch { return {}; }
  }

  async function probeAll(timeoutMs = PROBE_MS): Promise<EvaluationEnvironmentStatus> {
    const [harborStatus, docker] = await Promise.all([
      harbor.status(),
      run("docker", ["info", "--format", "{{.ServerVersion}}"], timeoutMs),
    ]);
    const credentials = await readCredentials();
    const local = docker.code === 0 ? { ok: true } : { ok: false, detail: docker.missing ? "没有安装 Docker" : "Docker 没有运行" };
    const providerStatus = (provider: EvaluationCloudProvider): EvaluationProviderStatus => {
      const label = provider === "modal"
        ? credentials.modal && maskCredential(credentials.modal.tokenId)
        : credentials.daytona && maskCredential(credentials.daytona.apiKey);
      return {
        connected: !!credentials[provider],
        ...(label ? { label } : {}),
        ...(provider === "daytona" && credentials.daytona?.apiUrl ? { apiUrl: credentials.daytona.apiUrl } : {}),
      };
    };
    cached = { harbor: harborStatus, local, modal: providerStatus("modal"), daytona: providerStatus("daytona") };
    return cached;
  }

  async function status(): Promise<EvaluationEnvironmentStatus> {
    // 安装期间不再探测，沿用上一次的结果，只把 Harbor 那一项换成正在安装。
    if (harbor.active() && cached) return { ...cached, harbor: { state: "installing" } };
    return probeAll();
  }

  async function installHarbor(input: EvaluationHarborInstallInput): Promise<EvaluationHarborInstallResult> {
    const result = await harbor.install(input);
    return result.ok ? { ok: true, status: await status() } : result;
  }

  async function connect(input: EvaluationProviderConnectInput): Promise<EvaluationProviderResult> {
    const port = options.credentials();
    if (!port) return UNAVAILABLE();
    if (harbor.active()) return BUSY_INSTALLING();
    const { provider } = input;
    const { name, credential } = PROVIDERS[provider];
    let saved: EvaluationCredentials;
    try { saved = await port.read(); } catch { return UNAVAILABLE(); }
    let merged: EvaluationCredentials;
    let label: string;
    let apiUrl: string | undefined;
    if (input.provider === "modal") {
      const tokenId = input.tokenId?.trim() ?? "";
      const tokenSecret = input.tokenSecret?.trim() ?? "";
      const invalid = fail("invalid", "请填写 Token ID 和 Token Secret。");
      if (!tokenId && !tokenSecret) {
        if (!saved.modal) return invalid;
        merged = { modal: saved.modal };
      } else if (!tokenId || !tokenSecret) return invalid;
      else merged = { modal: { tokenId, tokenSecret } };
      label = maskCredential(merged.modal!.tokenId);
    } else {
      const apiKey = input.apiKey?.trim() || saved.daytona?.apiKey;
      if (!apiKey) return fail("invalid", "请填写 API Key。");
      if (input.apiUrl === undefined) apiUrl = saved.daytona?.apiUrl;
      else {
        const url = input.apiUrl.trim();
        if (url && !/^https?:\/\//i.test(url)) return fail("invalid", "API 地址要以 http:// 或 https:// 开头。");
        apiUrl = url ? withoutTrailingSlashes(url) : undefined;
      }
      merged = { daytona: { apiKey, ...(apiUrl ? { apiUrl } : {}) } };
      label = maskCredential(apiKey);
    }
    const python = (await harbor.paths())?.python;
    if (!python) return fail("harbor", "先安装 Harbor。");
    const now = await probeAll(8_000);
    const connection = providerEnv(provider, merged);
    const verified = await run(python, ["-P", "-c", PROVIDERS[provider].verify], VERIFY_MS, { env: { ...baseEnv(), ...connection.env }, secrets: connection.secrets });
    if (verified.code === 3) return fail("rejected", `${name} 没有接受这个 ${credential}。`);
    if (verified.code !== 0) return fail("network", `连不上 ${name}，请检查网络后重试。`);
    try {
      await port.save(provider === "modal" ? { modal: merged.modal! } : { daytona: { apiKey: merged.daytona!.apiKey, apiUrl } });
    } catch { return UNAVAILABLE(); }
    const updated: EvaluationProviderStatus = { connected: true, label, ...(apiUrl ? { apiUrl } : {}) };
    cached = { ...now, [provider]: updated };
    return { ok: true, status: cached, ...(saved[provider] ? {} : { newlyConnected: true }) };
  }

  async function disconnect(provider: EvaluationCloudProvider): Promise<EvaluationProviderResult> {
    const port = options.credentials();
    if (!port) return UNAVAILABLE();
    if (harbor.active()) return BUSY_INSTALLING();
    try { await port.clear(provider); } catch { return UNAVAILABLE(); }
    return { ok: true, status: await status() };
  }

  return { status, installHarbor, connect, disconnect, installing: harbor.active, harbor };
}

/** 去掉末尾的斜杠；不用正则，免得长串斜杠拖慢匹配。 */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}
