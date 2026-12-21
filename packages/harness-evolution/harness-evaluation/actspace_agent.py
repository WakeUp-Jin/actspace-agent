"""把指定版本的 ActSpace 命令行装进 Harbor 容器。"""

import json
import os
import shlex
from pathlib import Path

from harbor.agents.installed.base import BaseInstalledAgent, NonZeroAgentExitCodeError
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


class ActSpaceAgent(BaseInstalledAgent):
    def __init__(self, *args, archives, artifact_root, selection_file, variant, user_context_root=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.env_prefix = {"current": "ACTSPACE_EVAL_CURRENT_", "candidate": "ACTSPACE_EVAL_CANDIDATE_"}[variant]
        # 容器架构（arm64 / x64）到命令行包路径，由评估插件找好。
        self.archives = {arch: Path(path) for arch, path in archives.items()}
        self.artifact_root = Path(artifact_root)
        self.selection_file = Path(selection_file)
        self.user_context_root = Path(user_context_root) if user_context_root else None

    @staticmethod
    def name():
        return "actspace"

    def get_version_command(self):
        return "/opt/actspace-agent/bin/actspace-agent --version"

    def _environment(self):
        # 容器只接收当前版本的连接。固定别名与连接编号无关。
        env = {"LLM_PROVIDER": "actspace_eval"}
        for field, name in (("API", "LLM_API"), ("BASE_URL", "ACTSPACE_EVAL_BASE_URL"),
                            ("API_KEY", "ACTSPACE_EVAL_API_KEY"), ("AUTH_SCHEME", "LLM_AUTH_SCHEME"),
                            ("PROXY_URL", "LLM_PROXY_URL")):
            value = os.environ.get(self.env_prefix + field)
            if value:
                env[name] = value
        if self.user_context_root:
            env["HOME"] = "/installed-agent/home"
        proxy = os.environ.get("ACTSPACE_CONTAINER_PROXY_URL")
        if proxy:
            env.update(http_proxy=proxy, https_proxy=proxy, all_proxy=proxy)
        return env

    async def install(self, environment: BaseEnvironment):
        env = {key: value for key, value in self._environment().items() if key in ("http_proxy", "https_proxy", "all_proxy")}
        architecture = await environment.exec(command="uname -m")
        arch = {"aarch64": "arm64", "x86_64": "x64"}.get(architecture.stdout.strip())
        if not arch:
            raise RuntimeError("命令行评估只支持 Linux arm64 / x64")
        archive = self.archives.get(arch)
        if not archive:
            raise RuntimeError(f"缺少 Linux {arch} 的命令行包")
        await self.exec_as_root(
            environment,
            command="apt-get update && apt-get install -y curl ca-certificates xz-utils ripgrep",
            env={**env, "DEBIAN_FRONTEND": "noninteractive"},
        )
        await self.exec_as_root(
            environment,
            command=("set -eu; arch=$(uname -m); "
                     "case $arch in "
                     "aarch64) arch=arm64; sha=6287aa46b6c375d816e63ae66d024fbbfd70404825aabdfdf898a970871d2f4b;; "
                     "x86_64) arch=x64; sha=1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce;; "
                     "*) exit 1;; esac; "
                     "curl -fsSL https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-$arch.tar.xz -o /installed-agent/node.tar.xz; "
                     "echo \"$sha  /installed-agent/node.tar.xz\" | sha256sum -c -; "
                     "tar -xJf /installed-agent/node.tar.xz --strip-components=1 -C /usr/local; "
                     "rm /installed-agent/node.tar.xz; "
                     "mkdir -p /installed-agent/data/harness/artifacts"),
            env=env,
        )
        await environment.upload_file(archive, "/installed-agent/agent.tar.gz")
        await environment.upload_dir(self.artifact_root, "/installed-agent/data/harness/artifacts")
        await environment.upload_file(self.selection_file, "/installed-agent/selection.json")
        if self.user_context_root:
            await environment.upload_dir(self.user_context_root / "data", "/installed-agent/data")
            await environment.upload_dir(self.user_context_root / "home", "/installed-agent/home")
        await self.exec_as_root(
            environment,
            command="tar -xzf /installed-agent/agent.tar.gz -C /opt",
        )

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext):
        instruction_file = self.logs_dir / "instruction.md"
        instruction_file.write_text(instruction)
        await environment.upload_file(instruction_file, "/installed-agent/instruction.md")
        workspace = await environment.exec(command="pwd")
        command = [
            "/opt/actspace-agent/bin/actspace-agent", "run",
            "--data-dir", "/installed-agent/data", "--workspace", workspace.stdout.strip(),
            "--harness", "/installed-agent/selection.json",
            "--foreign-artifacts", "/installed-agent/data/harness/artifacts",
            "--sandbox-inherited", "--approve-all", "--permission-mode", "full-access",
            "--input-file", "/installed-agent/instruction.md", "--out", "/logs/agent",
            "--json", "--model", self.model_name,
        ]
        result = await environment.exec(
            command=shlex.join(command) + " > /logs/agent/stdout.json 2> /logs/agent/stderr.log",
            env=self._environment(),
        )
        if result.return_code != 0:
            raise NonZeroAgentExitCodeError(f"ActSpace 命令行退出码 {result.return_code}，详见 agent/stderr.log")

    def populate_context_post_run(self, context: AgentContext):
        path = self.logs_dir / "result.json"
        if not path.exists():
            return
        usage = json.loads(path.read_text()).get("totalUsage", {})
        context.n_input_tokens = (usage.get("inputTokens") or 0) + (usage.get("cacheReadTokens") or 0) + (usage.get("cacheWriteTokens") or 0)
        context.n_output_tokens = usage.get("outputTokens") or 0
        context.n_cache_tokens = usage.get("cacheReadTokens") or 0
