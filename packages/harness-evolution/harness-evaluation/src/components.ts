import type {
  EvaluationAbortSignal,
  EvaluationCloudProvider,
  EvaluationComponentState,
  EvaluationCredentials,
  EvaluationCredentialsPort,
  EvaluationEnvironmentStatus,
  EvaluationProviderConnectInput,
  EvaluationProviderResult,
  EvaluationProviderStatus,
} from "@actspace/shared";
import { EVALUATION_CLOUD_PROVIDERS, maskCredential } from "@actspace/shared";
import { evaluationEnvironment } from "./environment.js";
import { runCommand } from "./process.js";
import { harborPython, installArguments, PROVIDERS, providerEnv } from "./providers.js";

const PROBE_MS = 15_000;
const VERIFY_MS = 20_000;
const INSTALL_MS = 10 * 60 * 1000;
const UV_PROBE_MS = 8_000;

type Run = { readonly code: number; readonly stdout: string; readonly missing?: boolean };

const fail = (reason: Extract<EvaluationProviderResult, { ok: false }>["reason"], message: string): EvaluationProviderResult => ({ ok: false, reason, message });
const BUSY_INSTALLING = (): EvaluationProviderResult => fail("busy", "组件还在安装，稍后再试。");
const UNAVAILABLE = (): EvaluationProviderResult => fail("unavailable", "评估服务不可用。");
const secretsOf = (credentials: EvaluationCredentials) => [
  ...(credentials.modal ? [credentials.modal.tokenId, credentials.modal.tokenSecret] : []),
  ...(credentials.daytona ? [credentials.daytona.apiKey] : []),
];

/** 评估环境的状态、云端组件的安装，以及云端登录信息的连接和断开。状态都在内存里，Host 重启就没了。 */
export function createEvaluationProviders(options: {
  env: NodeJS.ProcessEnv;
  lifetime?: EvaluationAbortSignal;
  credentials: () => EvaluationCredentialsPort | undefined;
  /** 有评估正在跑。 */
  busy: () => boolean;
}) {
  let installing: EvaluationCloudProvider | undefined;
  // install 从通过检查到 uv 真正开始之间要等探测，这段时间用它占住位置，别的安装、连接、断开和评估都当作正在安装。
  let preparing = false;
  const active = () => installing !== undefined || preparing;
  const failed = new Map<EvaluationCloudProvider, string>();
  let cached: EvaluationEnvironmentStatus | undefined;
  let harborVersion: string | undefined;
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
    const [python, harbor, docker, ...components] = await Promise.all([
      run("python3", ["--version"], timeoutMs),
      run("harbor", ["--version"], timeoutMs),
      run("docker", ["info", "--format", "{{.ServerVersion}}"], timeoutMs),
      ...EVALUATION_CLOUD_PROVIDERS.map(provider => run("python3", harborPython(PROVIDERS[provider].probe), timeoutMs)),
    ]);
    const credentials = await readCredentials();
    const match = /Python (\d+)\.(\d+)/.exec(python.stdout);
    const pythonOk = python.code === 0 && !!match && (+match[1]! > 3 || (+match[1]! === 3 && +match[2]! >= 12));
    const version = harbor.code === 0 ? /\d+\.\d+\.\d+/.exec(harbor.stdout)?.[0] : undefined;
    harborVersion = version;
    const base = pythonOk && version ? { ok: true } : { ok: false, detail: pythonOk ? "没有找到 Harbor" : "没有找到 Python 3.12 以上" };
    const local = docker.code === 0 ? { ok: true } : { ok: false, detail: docker.missing ? "没有安装 Docker" : "Docker 没有运行" };
    const states = new Map<EvaluationCloudProvider, EvaluationProviderStatus>();
    EVALUATION_CLOUD_PROVIDERS.forEach((provider, index) => {
      const probed = components[index]!.code === 0;
      let component: EvaluationComponentState = "missing";
      let componentError: string | undefined;
      if (base.ok && probed) { component = "installed"; failed.delete(provider); }
      else if (base.ok && failed.has(provider)) { component = "failed"; componentError = failed.get(provider); }
      const label = provider === "modal"
        ? credentials.modal && maskCredential(credentials.modal.tokenId)
        : credentials.daytona && maskCredential(credentials.daytona.apiKey);
      states.set(provider, {
        connected: !!credentials[provider],
        ...(label ? { label } : {}),
        ...(provider === "daytona" && credentials.daytona?.apiUrl ? { apiUrl: credentials.daytona.apiUrl } : {}),
        component,
        ...(componentError ? { componentError } : {}),
      });
    });
    cached = { base, local, modal: states.get("modal")!, daytona: states.get("daytona")! };
    return cached;
  }

  async function status(): Promise<EvaluationEnvironmentStatus> {
    if (installing && cached) {
      const { componentError: _ignored, ...rest } = cached[installing];
      return { ...cached, [installing]: { ...rest, component: "installing" } };
    }
    return probeAll();
  }

  async function install(provider: EvaluationCloudProvider): Promise<EvaluationProviderResult> {
    if (options.busy()) return fail("busy", "正在评估，结束后再试。");
    if (active()) return BUSY_INSTALLING();
    preparing = true;
    try {
      const now = await probeAll();
      // 紧接着取走版本号：后面有 await，别的探测可能把共享的 harborVersion 清掉。
      const version = harborVersion;
      if (!now.base.ok) return fail("component", `${now.base.detail}。`);
      if (version === undefined) return fail("component", "没有找到 Harbor。");
      if (now[provider].component === "installed") return { ok: true, status: now };
      const { name } = PROVIDERS[provider];
      const uv = await run("uv", ["--version"], UV_PROBE_MS);
      if (uv.code !== 0) return fail("component", `没有找到 uv，无法安装 ${name} 组件。`);
      const wanted = EVALUATION_CLOUD_PROVIDERS.filter(other => other === provider || now[other].component === "installed");
      const args = installArguments(version, wanted);
      const secrets = secretsOf(await readCredentials());
      installing = provider;
      failed.delete(provider);
      void (async () => {
        try {
          const result = await run("uv", args, INSTALL_MS, { secrets });
          if (result.code === 0) return;
          if (result.timedOut) { failed.set(provider, `安装 ${name} 组件失败：超过 10 分钟没有装完`); return; }
          if (options.lifetime?.aborted) return;
          const last = result.stdout.split("\n").map(line => line.trim()).filter(Boolean).at(-1) ?? (result.missing ? "没有找到 uv" : "uv 没有输出");
          failed.set(provider, `安装 ${name} 组件失败：${secrets.reduce((text, secret) => text.replaceAll(secret, "[已隐藏]"), last).slice(0, 300)}`);
        } catch { /* run 不抛错；兜底，避免未处理的拒绝 */ }
        finally {
          installing = undefined;
          await probeAll().catch(() => undefined);
        }
      })();
      return { ok: true, status: await status() };
    } finally {
      preparing = false;
    }
  }

  async function connect(input: EvaluationProviderConnectInput): Promise<EvaluationProviderResult> {
    const port = options.credentials();
    if (!port) return UNAVAILABLE();
    if (active()) return BUSY_INSTALLING();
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
        apiUrl = url ? url.replace(/\/+$/, "") : undefined;
      }
      merged = { daytona: { apiKey, ...(apiUrl ? { apiUrl } : {}) } };
      label = maskCredential(apiKey);
    }
    const now = await probeAll(8_000);
    if (now[provider].component !== "installed") return fail("component", `缺少 ${name} 组件。`);
    const connection = providerEnv(provider, merged);
    const verified = await run("python3", harborPython(PROVIDERS[provider].verify), VERIFY_MS, { env: { ...baseEnv(), ...connection.env }, secrets: connection.secrets });
    if (verified.code === 3) return fail("rejected", `${name} 没有接受这个 ${credential}。`);
    if (verified.code !== 0) return fail("network", `连不上 ${name}，请检查网络后重试。`);
    try {
      await port.save(provider === "modal" ? { modal: merged.modal! } : { daytona: { apiKey: merged.daytona!.apiKey, apiUrl } });
    } catch { return UNAVAILABLE(); }
    const updated: EvaluationProviderStatus = { connected: true, label, ...(apiUrl ? { apiUrl } : {}), component: now[provider].component };
    cached = { ...now, [provider]: updated };
    return { ok: true, status: cached, ...(saved[provider] ? {} : { newlyConnected: true }) };
  }

  async function disconnect(provider: EvaluationCloudProvider): Promise<EvaluationProviderResult> {
    const port = options.credentials();
    if (!port) return UNAVAILABLE();
    if (active()) return BUSY_INSTALLING();
    try { await port.clear(provider); } catch { return UNAVAILABLE(); }
    return { ok: true, status: await status() };
  }

  return { status, install, connect, disconnect, installing: active };
}
