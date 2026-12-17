import type { EvaluationCloudProvider, EvaluationCredentials, EvaluationPlace } from "@actspace/shared";
import { EVALUATION_CLOUD_PROVIDERS } from "@actspace/shared";

/** 验证 Modal Token：退出码 0 通过，3 对方不认，其它算连不上。只打印异常类名，不打印 Key。 */
const MODAL_VERIFY = `import asyncio, os, sys
from modal.client import _Client
from modal.config import config
from modal.exception import AuthError
async def main():
    await _Client.verify(config["server_url"], (os.environ["MODAL_TOKEN_ID"], os.environ["MODAL_TOKEN_SECRET"]))
try:
    asyncio.run(main())
except AuthError:
    sys.exit(3)
except Exception as e:
    print(type(e).__name__, file=sys.stderr); sys.exit(4)
`;

/** 验证 Daytona API Key：退出码含义同上。 */
const DAYTONA_VERIFY = `import os, sys, urllib.request, urllib.error
url = os.environ.get("DAYTONA_API_URL", "https://app.daytona.io/api").rstrip("/") + "/api-keys/current"
req = urllib.request.Request(url, headers={"Authorization": "Bearer " + os.environ["DAYTONA_API_KEY"]})
try:
    with urllib.request.urlopen(req, timeout=15) as r:
        sys.exit(0 if r.status == 200 else 4)
except urllib.error.HTTPError as e:
    sys.exit(3 if e.code in (401, 403) else 4)
except Exception as e:
    print(type(e).__name__, file=sys.stderr); sys.exit(4)
`;

type ProviderInfo = {
  readonly name: string;
  readonly credential: string;
  /** Harbor 的附加包名。 */
  readonly extra: string;
  /** 安装时要带的附加依赖。 */
  readonly requirements: readonly string[];
  /** 在 Harbor 的 Python 环境里检查这家的组件能不能导入。 */
  readonly probe: string;
  /** 在 Harbor 的 Python 环境里验证登录信息。 */
  readonly verify: string;
};

export const PROVIDERS = {
  modal: {
    name: "Modal",
    credential: "Token",
    extra: "modal",
    requirements: ["modal[api-proxy-support]"],
    probe: "from harbor.environments.modal import _HAS_MODAL as ok\nraise SystemExit(not ok)",
    verify: MODAL_VERIFY,
  },
  daytona: {
    name: "Daytona",
    credential: "API Key",
    extra: "daytona",
    // Harbor 0.20.0 和 Daytona SDK 2.x 不兼容，必须限制在 2.0 以下。
    requirements: ["daytona<2"],
    probe: "from harbor.environments.daytona.environment import _HAS_DAYTONA as ok\nraise SystemExit(not ok)",
    verify: DAYTONA_VERIFY,
  },
} as const satisfies Record<EvaluationCloudProvider, ProviderInfo>;

/** 评估开始前要从环境里清掉的变量，再按选中的那一家写入。 */
export const PROVIDER_ENV_NAMES = [
  "MODAL_TOKEN_ID",
  "MODAL_TOKEN_SECRET",
  "DAYTONA_API_KEY",
  "DAYTONA_API_URL",
  "DAYTONA_SERVER_URL",
  "DAYTONA_JWT_TOKEN",
  "DAYTONA_ORGANIZATION_ID",
] as const;

/** 选中那一家要写进环境的变量；`secrets` 只放密钥，不放 API 地址。 */
export function providerEnv(place: EvaluationPlace, credentials: EvaluationCredentials): { env: Record<string, string>; secrets: string[] } {
  if (place === "modal" && credentials.modal) {
    const { tokenId, tokenSecret } = credentials.modal;
    return { env: { MODAL_TOKEN_ID: tokenId, MODAL_TOKEN_SECRET: tokenSecret }, secrets: [tokenId, tokenSecret] };
  }
  if (place === "daytona" && credentials.daytona) {
    const { apiKey, apiUrl } = credentials.daytona;
    return { env: { DAYTONA_API_KEY: apiKey, ...(apiUrl ? { DAYTONA_API_URL: apiUrl } : {}) }, secrets: [apiKey] };
  }
  return { env: {}, secrets: [] };
}

// uv tool 安装的 harbor 通常有独立的 Python 环境。用入口脚本指定的解释器执行传进来的代码。
const LAUNCHER = `
import os, shutil, sys
with open(shutil.which("harbor"), "rb") as entry:
    interpreter = entry.readline(512).decode(errors="ignore").strip().removeprefix("#!")
if not os.path.basename(interpreter).startswith("python"):
    interpreter = sys.executable
os.execv(interpreter, [interpreter, "-P", "-c", sys.argv[1]])
`;

/** 传给 `python3` 的参数：在 Harbor 自己的 Python 环境里执行 `code`。代码经参数传入，不拼字符串。 */
export function harborPython(code: string): string[] {
  return ["-c", LAUNCHER, code];
}

/** `uv tool install` 的参数。每次都整个重装，所以要留下的组件必须全部写上；按固定顺序去重。 */
export function installArguments(version: string, providers: readonly EvaluationCloudProvider[]): string[] {
  const chosen = EVALUATION_CLOUD_PROVIDERS.filter(provider => providers.includes(provider));
  const extras = chosen.map(provider => PROVIDERS[provider].extra).join(",");
  return [
    "tool", "install", "--force", `harbor[${extras}]==${version}`,
    ...chosen.flatMap(provider => PROVIDERS[provider].requirements.flatMap(requirement => ["--with", requirement])),
  ];
}
