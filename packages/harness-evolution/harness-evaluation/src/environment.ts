import type { EvaluationAbortSignal, EvaluationCredentials, EvaluationEnvironment, EvaluationEnvironmentCheck, EvaluationPlace, ResolvedModelConnection } from "@actspace/shared";
import { isLoopbackHostAddress } from "@actspace/shared";
import { runCommand } from "./process.js";
import { harborPython, PROVIDER_ENV_NAMES, PROVIDERS, providerEnv } from "./providers.js";
import { ensureCloudArchive, evaluationResources, type EvaluationResources } from "./resources.js";

export async function checkEnvironment(place: EvaluationPlace, source: NodeJS.ProcessEnv, signal?: EvaluationAbortSignal, resources?: EvaluationResources, credentials: EvaluationCredentials = {}): Promise<EvaluationEnvironment> {
  const { env } = evaluationEnvironment(source, undefined, place);
  const cloud = place !== "local";
  const [python, harbor, docker] = await Promise.all([
    probe("python", "python3", ["--version"], version => { const match = /Python (\d+)\.(\d+)/.exec(version); return !!match && (+match[1]! > 3 || (+match[1]! === 3 && +match[2]! >= 12)); }),
    probe("harbor", "harbor", ["--version"], () => true),
    cloud ? undefined : probe("docker", "docker", ["info", "--format", "{{.ServerVersion}}"], () => true),
  ]);
  const checks: EvaluationEnvironmentCheck[] = docker ? [docker, python, harbor] : [python, harbor];
  if (cloud) {
    const { name } = PROVIDERS[place];
    const connected = !!credentials[place];
    checks.push({ id: "credentials", ok: connected, required: true, detail: connected ? "已连接" : `没有连接 ${name}` });
    const problems: string[] = [];
    if (!harbor.ok || !(await probe("harbor", "python3", harborPython(PROVIDERS[place].probe), () => true)).ok)
      problems.push(`缺少 ${name} 组件`);
    const ready = await (resources ? Promise.resolve(resources) : evaluationResources())
      .then(files => ensureCloudArchive(files, env, signal)).catch(() => false);
    if (!ready) problems.push("缺少 linux-x64 的 Agent 包，无法自动生成。请在 Linux 上运行 pnpm package:agent-cli --linux-portable");
    if (problems.length) {
      harbor.ok = false;
      harbor.detail = problems.join("；");
    }
  }
  return { available: checks.every(check => !check.required || check.ok), checks };
  async function probe(id: "docker" | "python" | "harbor", command: string, args: string[], valid: (version: string) => boolean) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000); timer.unref();
    const abort = () => controller.abort(); signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) controller.abort();
    try {
      const result = await runCommand(command, args, { env, signal: controller.signal });
      const ok = result.code === 0 && valid(result.stdout);
      return { id, ok, required: true, detail: ok ? result.stdout.trim() : `需要可用的 ${id === "python" ? "Python 3.12 以上" : command}` };
    } catch { return { id, ok: false, required: true, detail: `需要可用的 ${id === "python" ? "Python 3.12 以上" : command}` }; }
    finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  }
}

/** Harbor 的 HTTP 客户端不自带 SOCKS；容器里的回环代理要指向 Docker Host。 */
export function evaluationEnvironment(source: NodeJS.ProcessEnv, models?: Record<"current" | "candidate", ResolvedModelConnection>, place: EvaluationPlace = "local", credentials: EvaluationCredentials = {}): { env: NodeJS.ProcessEnv; containerProxy?: string; secrets: string[] } {
  const env = { ...source };
  for (const name of PROVIDER_ENV_NAMES) delete env[name];
  const http = [source.https_proxy, source.HTTPS_PROXY, source.http_proxy, source.HTTP_PROXY, source.all_proxy, source.ALL_PROXY].find(url => url && /^https?:/i.test(url));
  for (const name of ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]) { if (http) env[name] = http; else delete env[name]; }
  const containerUrl = (url: string) => {
    const parsed = new URL(url);
    if (isLoopbackHostAddress(parsed.hostname.replace(/\.$/, ""))) {
      if (place !== "local") return undefined;
      parsed.hostname = "host.docker.internal";
    }
    return parsed.href.replace(/\/$/, "");
  };
  const containerProxy = http ? containerUrl(http) : undefined;
  if (containerProxy) env.ACTSPACE_CONTAINER_PROXY_URL = containerProxy;
  else delete env.ACTSPACE_CONTAINER_PROXY_URL;
  // Harbor 在同一个进程里调度两版。连接编号只用于 Host 查表和基线，变量名只取决于版本。
  const secrets = new Set<string>();
  for (const variant of ["current", "candidate"] as const) {
    const prefix = `ACTSPACE_EVAL_${variant.toUpperCase()}_`;
    const model = models?.[variant];
    const proxy = model?.proxyUrl ? containerUrl(model.proxyUrl) : undefined;
    if (model?.proxyUrl && !proxy) throw new Error("云端无法访问本机的模型代理，请改用云端可访问的地址或关闭模型代理。");
    if (model?.apiKey) secrets.add(model.apiKey);
    // 回放复用 Docker 环境，必须清除上一条连接的可选字段。
    const fields = { API: model?.api, BASE_URL: model?.baseUrl, API_KEY: model?.apiKey, AUTH_SCHEME: model?.authScheme, PROXY_URL: proxy };
    for (const [name, value] of Object.entries(fields)) {
      if (value) env[prefix + name] = value;
      else delete env[prefix + name];
    }
  }
  const provider = providerEnv(place, credentials);
  Object.assign(env, provider.env);
  for (const secret of provider.secrets) secrets.add(secret);
  return { env, containerProxy, secrets: [...secrets] };
}
