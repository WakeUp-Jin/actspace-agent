import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EvaluationAbortSignal, EvaluationEnvironment, EvaluationEnvironmentCheck, EvaluationPlace, ResolvedModelConnection } from "@actspace/shared";
import { isLoopbackHostAddress } from "@actspace/shared";
import { runCommand } from "./process.js";
import { ensureCloudArchive, evaluationResources, type EvaluationResources } from "./resources.js";

// uv tool 安装的 harbor 通常有独立的 Python 环境。用入口脚本指定的解释器检查 Harbor 自己的导入结果。
const MODAL_PROBE = `
import os, shutil, sys
with open(shutil.which("harbor"), "rb") as entry:
    interpreter = entry.readline(512).decode(errors="ignore").strip().removeprefix("#!")
if not os.path.basename(interpreter).startswith("python"):
    interpreter = sys.executable
os.execv(interpreter, [interpreter, "-P", "-c", "from harbor.environments.modal import _HAS_MODAL; raise SystemExit(not _HAS_MODAL)"])
`;

export async function checkEnvironment(place: EvaluationPlace, source: NodeJS.ProcessEnv, signal?: EvaluationAbortSignal, resources?: EvaluationResources): Promise<EvaluationEnvironment> {
  const { env } = evaluationEnvironment(source, undefined, place);
  const cloud = place === "cloud";
  const tokens = !!env.MODAL_TOKEN_ID?.trim() && !!env.MODAL_TOKEN_SECRET?.trim();
  delete env.MODAL_TOKEN_ID;
  delete env.MODAL_TOKEN_SECRET;
  const [python, harbor, docker] = await Promise.all([
    probe("python", "python3", ["--version"], version => { const match = /Python (\d+)\.(\d+)/.exec(version); return !!match && (+match[1]! > 3 || (+match[1]! === 3 && +match[2]! >= 12)); }),
    probe("harbor", "harbor", ["--version"], () => true),
    cloud ? undefined : probe("docker", "docker", ["info", "--format", "{{.ServerVersion}}"], () => true),
  ]);
  const checks: EvaluationEnvironmentCheck[] = docker ? [docker, python, harbor] : [python, harbor];
  if (cloud) {
    const configured = tokens || await stat(join(env.HOME ?? homedir(), ".modal.toml")).then(info => info.isFile(), () => false);
    checks.push({ id: "modal-token", ok: configured, required: true, detail: configured ? "已配置" : "缺少 ~/.modal.toml 或 MODAL_TOKEN_ID、MODAL_TOKEN_SECRET" });
    const problems: string[] = [];
    if (!harbor.ok || !(await probe("harbor", "python3", ["-c", MODAL_PROBE], () => true)).ok)
      problems.push("需要 Harbor 的 Modal 附加包，请运行 uv tool install --upgrade 'harbor[modal]'");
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
export function evaluationEnvironment(source: NodeJS.ProcessEnv, models?: Record<"current" | "candidate", ResolvedModelConnection>, place: EvaluationPlace = "local"): { env: NodeJS.ProcessEnv; containerProxy?: string; secrets: string[] } {
  const env = { ...source };
  const http = [source.https_proxy, source.HTTPS_PROXY, source.http_proxy, source.HTTP_PROXY, source.all_proxy, source.ALL_PROXY].find(url => url && /^https?:/i.test(url));
  for (const name of ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]) { if (http) env[name] = http; else delete env[name]; }
  const containerUrl = (url: string) => {
    const parsed = new URL(url);
    if (isLoopbackHostAddress(parsed.hostname.replace(/\.$/, ""))) {
      if (place === "cloud") return undefined;
      parsed.hostname = "host.docker.internal";
    }
    return parsed.href.replace(/\/$/, "");
  };
  const containerProxy = http ? containerUrl(http) : undefined;
  if (containerProxy) env.ACTSPACE_CONTAINER_PROXY_URL = containerProxy;
  else delete env.ACTSPACE_CONTAINER_PROXY_URL;
  // Harbor 在同一个进程里调度两版。连接编号只用于 Host 查表和基线，变量名只取决于版本。
  const secrets = new Set([source.MODAL_TOKEN_ID, source.MODAL_TOKEN_SECRET].filter((value): value is string => !!value));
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
  if (place === "local") {
    delete env.MODAL_TOKEN_ID;
    delete env.MODAL_TOKEN_SECRET;
  }
  return { env, containerProxy, secrets: [...secrets] };
}
