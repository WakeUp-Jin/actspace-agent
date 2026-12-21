import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { evaluationEnvironment } from "../environment.js";

// 只需要 Python 标准库。用替身加载适配器，不依赖 Harbor 或云端账户。
const interpreter = process.platform === "win32" ? "python" : "python3";
const python = spawnSync(interpreter, ["--version"]);
function runAdapter(check: string, env: NodeJS.ProcessEnv = {}) {
  const adapter = fileURLToPath(new URL("../../actspace_agent.py", import.meta.url));
  const result = spawnSync(interpreter, ["-I", "-B", "-c", `
import os, runpy, sys
from unittest.mock import Mock
for name in ("harbor.agents.installed.base", "harbor.environments.base", "harbor.models.agent.context"):
    sys.modules[name] = Mock(BaseInstalledAgent=object)
def agent(variant, archives={}):
    return runpy.run_path(sys.argv[1])["ActSpaceAgent"](archives=archives, artifact_root=".", selection_file="test", variant=variant)
${check}
`, adapter], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  expect(result.status, result.stderr).toBe(0);
}

it.skipIf(python.status !== 0)("适配器只把专用容器代理传给安装和运行命令", () => {
  runAdapter(`
current = agent("current")
names = ("http_proxy", "https_proxy", "all_proxy")
os.environ.clear()
os.environ.update(dict.fromkeys(names, "http://127.0.0.1:7897"))
assert not set(names).intersection(current._environment())
os.environ["ACTSPACE_CONTAINER_PROXY_URL"] = "http://proxy.example:7897"
assert all(current._environment()[name] == "http://proxy.example:7897" for name in names)
`);
});

it.skipIf(python.status !== 0)("按容器架构上传评估插件给的命令行包，没有这个架构的包时先报错、不装依赖", () => {
  runAdapter(`
import asyncio
from pathlib import Path
from types import SimpleNamespace
def install(machine, archives):
    current, uploads, installs = agent("current", archives), [], []
    async def run(command): return SimpleNamespace(stdout=machine + "\\n")
    async def upload_file(source, target): uploads.append((str(source), target))
    async def upload_dir(source, target): pass
    async def exec_as_root(environment, command, env=None): installs.append(command)
    current.exec_as_root = exec_as_root
    try:
        asyncio.run(current.install(SimpleNamespace(exec=run, upload_file=upload_file, upload_dir=upload_dir)))
    except RuntimeError as error:
        return str(error), installs
    return [source for source, target in uploads if target == "/installed-agent/agent.tar.gz"]
own = {"arm64": "/packages/linux-arm64/actspace-agent.tar.gz", "x64": "/packages/linux-x64/actspace-agent.tar.gz"}
assert install("aarch64", own) == [str(Path(own["arm64"]))]
assert install("x86_64", own) == [str(Path(own["x64"]))]
shared = dict.fromkeys(own, "/app/evaluation/agent-cli-managed/actspace-agent.tar.gz")
assert install("aarch64", shared) == install("x86_64", shared) == [str(Path(shared["x64"]))]
error, installs = install("x86_64", {"arm64": own["arm64"]})
assert "Linux x64" in error and installs == []
error, installs = install("riscv64", own)
assert "arm64 / x64" in error and installs == []
`);
});

it.skipIf(python.status !== 0)("两版使用不同连接时隔离密钥、协议、地址、鉴权与代理", () => {
  const current = { model: "one", provider: "AiAPI", api: "anthropic-messages" as const, baseUrl: "https://one.invalid", apiKey: "current-key", authScheme: "bearer" as const, proxyUrl: "https://proxy.invalid" };
  const candidate = { model: "two", provider: "aiapi", api: "openai-responses" as const, baseUrl: "https://two.invalid", apiKey: "candidate-key" };
  const previous = evaluationEnvironment({}, { current, candidate: current });
  const { env, secrets } = evaluationEnvironment(previous.env, { current, candidate });
  expect(secrets).toEqual([current.apiKey, candidate.apiKey]);
  runAdapter(`
assert agent("current")._environment() == {
    "LLM_PROVIDER": "actspace_eval", "LLM_API": "anthropic-messages",
    "ACTSPACE_EVAL_BASE_URL": "https://one.invalid", "ACTSPACE_EVAL_API_KEY": "current-key",
    "LLM_AUTH_SCHEME": "bearer", "LLM_PROXY_URL": "https://proxy.invalid",
}
assert agent("candidate")._environment() == {
    "LLM_PROVIDER": "actspace_eval", "LLM_API": "openai-responses",
    "ACTSPACE_EVAL_BASE_URL": "https://two.invalid", "ACTSPACE_EVAL_API_KEY": "candidate-key",
}
`, env);
});
