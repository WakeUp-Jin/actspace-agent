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
def agent(variant):
    return runpy.run_path(sys.argv[1])["ActSpaceAgent"](archive_root=".", artifact_root=".", selection_file="test", variant=variant)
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
