import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { EvaluationAbortSignal, EvaluationPlace } from "@actspace/shared";
import { runCommand } from "./process.js";

/** 使用 Docker 服务端架构；临时配置只交给这次 Harbor，保留用户连接和插件。 */
export async function prepareDockerEvaluation(options: {
  place: EvaluationPlace;
  env: NodeJS.ProcessEnv;
  resultDir: string;
  containerProxy?: string;
  signal?: EvaluationAbortSignal;
}) {
  const { place, env, resultDir, containerProxy, signal } = options;
  const cleanup = async () => {};
  if (place === "cloud") return { environment: { type: "daytona" }, env, cleanup };
  const architecture = await runCommand("docker", ["info", "--format", "{{.Architecture}}"], { env, signal });
  if (architecture.code !== 0) throw new Error("无法读取 Docker 服务端架构");
  const environment = {
    type: "docker",
    ...(/^(arm64|aarch64)$/i.test(architecture.stdout.trim()) ? { force_build: true } : {}),
  };
  if (!containerProxy) return { environment, env, cleanup };
  const source = resolve(env.DOCKER_CONFIG ?? join(env.HOME ?? homedir(), ".docker"));
  await mkdir(resultDir, { recursive: true });
  const directory = await mkdtemp(join(resultDir, "docker-config-"));
  const remove = () => rm(directory, { recursive: true, force: true });
  try {
    const config = await readFile(join(source, "config.json"), "utf8").then(
      (text) => JSON.parse(text),
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return {};
        throw error;
      },
    );
    config.proxies = {
      ...config.proxies,
      default: { ...config.proxies?.default, httpProxy: containerProxy, httpsProxy: containerProxy },
    };
    // 插件默认搜索路径随 DOCKER_CONFIG 改变，补回原目录；额外目录保持原意。
    config.cliPluginsExtraDirs = [
      ...new Set([
        ...(config.cliPluginsExtraDirs ?? []).map((path: string) => resolve(path)),
        join(source, "cli-plugins"),
      ]),
    ];
    await writeFile(join(directory, "config.json"), JSON.stringify(config), { mode: 0o600 });
    // currentContext 的元数据不在 config.json 内，继续只读使用原上下文目录。
    const contexts = join(source, "contexts");
    if (
      await access(contexts).then(
        () => true,
        () => false,
      )
    )
      // A Windows directory junction does not require Developer Mode. Cleanup
      // removes only the link in this run's temporary Docker configuration.
      await symlink(contexts, join(directory, "contexts"), process.platform === "win32" ? "junction" : "dir");
    const childEnv = { ...env, DOCKER_CONFIG: directory };
    for (const plugin of ["buildx", "compose"]) {
      const check = await runCommand("docker", [plugin, "version"], { env: childEnv, signal });
      if (check.code !== 0) throw new Error(`临时 Docker 配置找不到 ${plugin} 插件`);
    }
    return { environment, env: childEnv, cleanup: remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
