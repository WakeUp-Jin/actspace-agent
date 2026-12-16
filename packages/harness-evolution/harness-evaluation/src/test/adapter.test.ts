import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// 只需要 Python 标准库。用替身加载适配器，不依赖 Harbor 或云端账户。
const python = spawnSync("python3", ["--version"]);
it.skipIf(python.status !== 0)("适配器只把专用容器代理传给安装和运行命令", () => {
  const adapter = fileURLToPath(new URL("../../actspace_agent.py", import.meta.url));
  const result = spawnSync("python3", ["-I", "-B", "-c", `
import os, runpy, sys
from unittest.mock import Mock
for name in ("harbor.agents.installed.base", "harbor.environments.base", "harbor.models.agent.context"):
    sys.modules[name] = Mock(BaseInstalledAgent=object)
agent = runpy.run_path(sys.argv[1])["ActSpaceAgent"](archive_root=".", artifact_root=".", selection_file="test", variant="current")
names = ("http_proxy", "https_proxy", "all_proxy")
os.environ.clear()
os.environ.update(dict.fromkeys(names, "http://127.0.0.1:7897"))
assert not set(names).intersection(agent._environment())
os.environ["ACTSPACE_CONTAINER_PROXY_URL"] = "http://proxy.example:7897"
assert all(agent._environment()[name] == "http://proxy.example:7897" for name in names)
`, adapter], { encoding: "utf8", env: { PATH: process.env.PATH } });
  expect(result.status, result.stderr).toBe(0);
});
