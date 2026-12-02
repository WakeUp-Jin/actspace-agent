import type { EvaluationAbortSignal, EvaluationEnvironment, EvaluationEnvironmentCheck, EvaluationPlace, ResolvedModelConnection } from "@actspace/shared";
import { runCommand } from "./process.js";

export async function checkEnvironment(place: EvaluationPlace, env: NodeJS.ProcessEnv, signal?: EvaluationAbortSignal): Promise<EvaluationEnvironment> {
  const checks: EvaluationEnvironmentCheck[] = await Promise.all([
    probe("docker", "docker", ["info", "--format", "{{.ServerVersion}}"], () => true),
    probe("python", "python3", ["--version"], version => { const match = /Python (\d+)\.(\d+)/.exec(version); return !!match && (+match[1]! > 3 || (+match[1]! === 3 && +match[2]! >= 12)); }),
    probe("harbor", "harbor", ["--version"], () => true),
  ]);
  checks.push({ id: "daytona-api-key", ok: !!env.DAYTONA_API_KEY?.trim(), required: place === "cloud", detail: env.DAYTONA_API_KEY?.trim() ? "已配置" : "未配置 DAYTONA_API_KEY" });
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
export function evaluationEnvironment(source: NodeJS.ProcessEnv, model?: ResolvedModelConnection, place: EvaluationPlace = "local"): { env: NodeJS.ProcessEnv; containerProxy?: string; secrets: string[] } {
  const env = { ...source };
  const http = [source.https_proxy, source.HTTPS_PROXY, source.http_proxy, source.HTTP_PROXY, source.all_proxy, source.ALL_PROXY].find(url => url && /^https?:/i.test(url));
  for (const name of ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]) { if (http) env[name] = http; else delete env[name]; }
  const containerUrl = (url: string) => {
    const parsed = new URL(url);
    if (place === "local" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) parsed.hostname = "host.docker.internal";
    return parsed.href.replace(/\/$/, "");
  };
  const containerProxy = http ? containerUrl(http) : undefined;
  if (containerProxy) env.ACTSPACE_CONTAINER_PROXY_URL = containerProxy;
  if (model) {
    const provider = model.provider.toUpperCase();
    if (!/^[A-Z0-9_-]+$/.test(provider)) throw new Error("模型供应商标识无法用于环境变量");
    Object.assign(env, { LLM_PROVIDER: model.provider, LLM_API: model.api, [`${provider}_BASE_URL`]: model.baseUrl, [`${provider}_API_KEY`]: model.apiKey });
    if (model.authScheme) env.LLM_AUTH_SCHEME = model.authScheme; else delete env.LLM_AUTH_SCHEME;
    if (model.proxyUrl) env.LLM_PROXY_URL = containerUrl(model.proxyUrl); else delete env.LLM_PROXY_URL;
  }
  return { env, containerProxy, secrets: [model?.apiKey, source.DAYTONA_API_KEY].filter((value): value is string => !!value) };
}
