import type { EvaluationCloudProvider, EvaluationCredentials, EvaluationCredentialsPort } from "@actspace/shared";
import type { ServiceSettings } from "@actspace/settings";

const NAMES = {
  modal: ["modal-token-id", "modal-token-secret"],
  daytona: ["daytona-api-key", "daytona-api-url"],
} as const satisfies Record<EvaluationCloudProvider, readonly string[]>;

/** 评估登录信息和模型密钥同一种存法：`secrets.json`，用途 `evaluation`。 */
export function createHostEvaluationCredentialsPort(store: Pick<ServiceSettings, "port">): EvaluationCredentialsPort {
  const secrets = store.port("evaluation");
  return Object.freeze({
    async read(): Promise<EvaluationCredentials> {
      const [tokenId, tokenSecret, apiKey, apiUrl] = await Promise.all([
        secrets.get("modal-token-id"), secrets.get("modal-token-secret"), secrets.get("daytona-api-key"), secrets.get("daytona-api-url"),
      ]);
      return {
        ...(tokenId && tokenSecret ? { modal: { tokenId, tokenSecret } } : {}),
        ...(apiKey ? { daytona: { apiKey, ...(apiUrl ? { apiUrl } : {}) } } : {}),
      };
    },
    save(credentials: EvaluationCredentials): Promise<void> {
      return secrets.transact(async () => {
        if (credentials.modal) {
          await secrets.set("modal-token-id", credentials.modal.tokenId);
          await secrets.set("modal-token-secret", credentials.modal.tokenSecret);
        }
        if (credentials.daytona) {
          await secrets.set("daytona-api-key", credentials.daytona.apiKey);
          if (credentials.daytona.apiUrl) await secrets.set("daytona-api-url", credentials.daytona.apiUrl);
          else await secrets.delete("daytona-api-url");
        }
      });
    },
    clear(provider: EvaluationCloudProvider): Promise<void> {
      return secrets.transact(async () => { for (const name of NAMES[provider]) await secrets.delete(name); });
    },
  });
}
