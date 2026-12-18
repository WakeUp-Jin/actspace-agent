import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvaluationAbortSignal, EvaluationHarborInstallInput, EvaluationHarborStatus } from "@actspace/shared";
import { evaluationHarborInstallProblem, homePath } from "@actspace/shared";
import { runCommand } from "./process.js";

const INSTALL_MS = 15 * 60 * 1000;
const READY_FILE = "actspace-ready.json";
const PYTHON_DIRECTORY = "python";
const WINDOWS = process.platform === "win32";
/** 依赖清单在包目录的 `harbor/` 下，源码和编译后都用同一个相对位置。 */
const MANIFEST = fileURLToPath(new URL("../harbor/requirements.lock", import.meta.url));
// 装完后在这个环境里导入一遍三个包，顺便取出 Harbor 的版本号。
const IMPORT_CHECK = "import harbor, modal, daytona, importlib.metadata as m; print(m.version('harbor'))";
const PROXY_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"] as const;

type Failure = { readonly ok: false; readonly reason: "invalid" | "busy" | "unavailable"; readonly message: string };
const fail = (reason: Failure["reason"], message: string): Failure => ({ ok: false, reason, message });
const exists = (path: string) => access(path).then(() => true, () => false);

/** 命令输出的最后一行非空内容。 */
const lastLine = (output: string) => output.split("\n").map(line => line.trim()).filter(Boolean).at(-1);

/**
 * 应用自己安装的 Harbor：用随应用的 `uv` 把钉死版本的 Harbor 和 Modal、Daytona 组件装进 `<主目录>/runtime/harbor/<清单摘要>/`。
 * 装好的标志是目录里的 `actspace-ready.json`；状态都靠它和内存里的「正在装、上次失败」推出来，Host 重启后「失败」就没了。
 */
export function createHarborInstall(options: {
  dataRoot: string;
  env: NodeJS.ProcessEnv;
  lifetime?: EvaluationAbortSignal;
  /** 有评估正在跑。 */
  busy: () => boolean;
}) {
  const root = homePath(options.dataRoot, "harborRuntime");
  // install 从通过检查到真正开始之间要等查找 uv 和读状态，这段时间用 preparing 占住位置，别的安装、连接、断开和评估都当作正在安装。
  let preparing = false;
  let running = false;
  let failed: string | undefined;
  let digestOf: Promise<string> | undefined;
  const active = () => preparing || running;

  const digest = () => digestOf ??= readFile(MANIFEST).then(content => createHash("sha256").update(content).digest("hex").slice(0, 16));
  const executable = (target: string, name: "harbor" | "python") => join(target, WINDOWS ? "Scripts" : "bin", WINDOWS ? `${name}.exe` : name);

  /** 主进程用环境变量传来的 uv 为准（文件不在就是没有）；没传时才找开发版仓库里下载好的。从不查 PATH。 */
  async function findUv(): Promise<string | undefined> {
    const configured = options.env.ACTSPACE_UV_PATH;
    if (configured) return await exists(configured) ? configured : undefined;
    let directory = dirname(fileURLToPath(import.meta.url));
    while (true) {
      const candidate = join(directory, "dist/evaluation/uv", `${process.platform}-${process.arch}`, WINDOWS ? "uv.exe" : "uv");
      if (await exists(candidate)) return candidate;
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  }

  async function readReady(directory: string): Promise<{ digest: string; harborVersion: string } | undefined> {
    try {
      const ready = JSON.parse(await readFile(join(directory, READY_FILE), "utf8")) as Record<string, unknown>;
      return typeof ready.digest === "string" && typeof ready.harborVersion === "string" ? { digest: ready.digest, harborVersion: ready.harborVersion } : undefined;
    } catch { return undefined; }
  }

  /** 当前清单对应的环境装好了才有值。 */
  async function installed(): Promise<{ harbor: string; python: string; version: string } | undefined> {
    const target = join(root, await digest());
    const ready = await readReady(target);
    const harbor = executable(target, "harbor");
    if (ready?.digest !== await digest() || !await exists(harbor)) return undefined;
    return { harbor, python: executable(target, "python"), version: ready.harborVersion };
  }

  async function hasOutdated(): Promise<boolean> {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const current = await digest();
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === PYTHON_DIRECTORY || entry.name === current) continue;
      if (await readReady(join(root, entry.name))) return true;
    }
    return false;
  }

  async function status(): Promise<EvaluationHarborStatus> {
    if (running) return { state: "installing" };
    const ready = await installed();
    if (ready) return { state: "installed", version: ready.version };
    if (failed) return { state: "failed", error: failed };
    if (await hasOutdated()) return { state: "outdated" };
    return { state: await findUv() ? "missing" : "unavailable" };
  }

  async function paths(): Promise<{ harbor: string; python: string } | undefined> {
    const ready = await installed();
    return ready ? { harbor: ready.harbor, python: ready.python } : undefined;
  }

  async function install(input: EvaluationHarborInstallInput): Promise<{ ok: true } | Failure> {
    if (options.busy()) return fail("busy", "正在评估，结束后再试。");
    if (active()) return fail("busy", "Harbor 还在安装，稍后再试。");
    preparing = true;
    try {
      const uv = await findUv();
      if (!uv) return fail("unavailable", "这台机器上没有随应用的 uv。");
      if (evaluationHarborInstallProblem(input)) return fail("invalid", "代理地址要以 http:// 或 https:// 开头。");
      if (await installed()) return { ok: true };
      running = true;
      failed = undefined;
      void run(uv, input.proxyUrl?.trim() || undefined);
      return { ok: true };
    } finally {
      preparing = false;
    }
  }

  /** 后台安装，不抛错：失败记进 `failed`，Host 关闭时静默收场。 */
  async function run(uv: string, proxyUrl: string | undefined): Promise<void> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, INSTALL_MS); timer.unref();
    const abort = () => controller.abort();
    options.lifetime?.addEventListener("abort", abort, { once: true });
    if (options.lifetime?.aborted) controller.abort();
    const target = join(root, await digest());
    try {
      const env: NodeJS.ProcessEnv = { ...options.env, UV_PYTHON_INSTALL_DIR: join(root, PYTHON_DIRECTORY), UV_NO_CONFIG: "1", UV_NO_CACHE: "1", UV_PYTHON_DOWNLOADS: "automatic" };
      if (proxyUrl) for (const name of PROXY_NAMES) env[name] = proxyUrl;
      // 代理地址里可能带账号密码：连同密码单独一份，输出里出现都按密钥处理。
      const secrets = proxyUrl ? [proxyUrl, ...(URL.canParse(proxyUrl) ? [new URL(proxyUrl).password].filter(Boolean) : [])] : [];
      const step = async (command: string, args: readonly string[]) => {
        const result = await runCommand(command, args, { env, signal: controller.signal, secrets });
        if (result.code !== 0) throw new Error(lastLine(result.stdout) ?? `${command} 退出码 ${result.code}`);
        return result.stdout;
      };
      await rm(target, { recursive: true, force: true });
      await mkdir(root, { recursive: true });
      await step(uv, ["venv", target, "--python", "3.12", "--managed-python"]);
      const python = executable(target, "python");
      await step(uv, ["pip", "install", "--python", python, "--require-hashes", "-r", MANIFEST]);
      const version = lastLine(await step(python, ["-P", "-c", IMPORT_CHECK]));
      if (!version) throw new Error("没有读到 Harbor 的版本号");
      await writeFile(join(target, READY_FILE), JSON.stringify({ digest: await digest(), harborVersion: version, installedAt: new Date().toISOString() }));
      // 清掉清单变化前装的旧环境；uv 下载的 Python 留着，新环境还用它。
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== PYTHON_DIRECTORY && join(root, entry.name) !== target) await rm(join(root, entry.name), { recursive: true, force: true });
      }
    } catch (error) {
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      if (options.lifetime?.aborted) return;
      if (timedOut) failed = "超过 15 分钟没有装完";
      else failed = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    } finally {
      clearTimeout(timer);
      options.lifetime?.removeEventListener("abort", abort);
      running = false;
    }
  }

  return { status, install, active, paths };
}
