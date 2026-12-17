import type { EvaluationCloudProvider, EvaluationCredentials, EvaluationPlace } from "@actspace/shared";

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
  /** 在 Harbor 的 Python 环境里验证登录信息。 */
  readonly verify: string;
};

export const PROVIDERS = {
  modal: {
    name: "Modal",
    credential: "Token",
    verify: MODAL_VERIFY,
  },
  daytona: {
    name: "Daytona",
    credential: "API Key",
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
