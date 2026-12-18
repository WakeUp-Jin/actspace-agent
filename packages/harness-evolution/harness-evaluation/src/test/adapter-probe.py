"""假 Harbor 用真实适配器核对任务环境。只使用测试凭据。"""
import json
import os
import runpy
import sys
from pathlib import Path
from unittest.mock import Mock

for name in ("harbor.agents.installed.base", "harbor.environments.base", "harbor.models.agent.context"):
    sys.modules[name] = Mock(BaseInstalledAgent=object)
agent = runpy.run_path(str(Path(__file__).parents[2] / "actspace_agent.py"))["ActSpaceAgent"]
job = json.loads(Path(sys.argv[1]).read_text())
for config in job["agents"]:
    variant = config["kwargs"]["variant"]
    key = "replay-only-key" if config["model_name"] == "original" else "secret-never-write"
    assert os.environ[f"ACTSPACE_EVAL_{variant.upper()}_API_KEY"] == key
    env = agent(**config["kwargs"])._environment()
    assert env["LLM_PROVIDER"] == "actspace_eval"
    assert env["LLM_API"] == "openai-completions"
    assert env["ACTSPACE_EVAL_API_KEY"] == key
    assert env["ACTSPACE_EVAL_BASE_URL"] == "https://fixture.invalid"
    assert [name for name in env if name.endswith("_API_KEY")] == ["ACTSPACE_EVAL_API_KEY"]
    assert not any(name.startswith(("MODAL_", "DAYTONA_")) for name in env)
