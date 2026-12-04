/**
 * 订阅模块的来源密钥（账号凭据、订阅自己的 webhook secret 等）：和连接 Key 共用 secrets.json 的 `providerCredentials`，
 * 键是 `subscription:account:<id>` / `subscription:subscription:<id>`。
 *
 * 只经 SettingsStore：读内存快照，写走同一条串行队列和同一个落盘函数，不另开读写者。
 * 值不进日志、不进 settings.json、不回给渲染进程；错误信息里没有值。
 */
import { ProviderSettingsError } from "../types";
import { isSubscriptionSecretId } from "../secrets-file";
import type { SettingsStore } from "../store";
import { cloneJson } from "../utils";

/** 订阅模块在 Host 端口上看到的密钥库（形状和 `@actspace/subscription` 的 `SubscriptionSecrets` 一致）。 */
export interface SubscriptionSecretStore {
  get(id: string): Promise<string | undefined>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
}

function assertSecretId(id: string): void {
  // 不合规的键写进去会让下次启动解析 secrets.json 失败（整个凭据文件被判无效），所以在入口拒绝。
  if (!isSubscriptionSecretId(id)) throw new ProviderSettingsError("订阅密钥的 id 格式不对。", "invalid_api_key");
}

async function mutate(store: SettingsStore, change: (credentials: Record<string, string>) => boolean): Promise<void> {
  await store.enqueueMutation(async () => {
    store.assertCredentialStorageWritable();
    const previous = cloneJson(store.secrets);
    if (!change(store.secrets.providerCredentials)) return;
    try {
      await store.writeSecretsFile();
    } catch (error) {
      store.secrets = previous;
      throw error;
    }
  });
}

export function createSubscriptionSecretStore(store: SettingsStore): SubscriptionSecretStore {
  return Object.freeze({
    get: async (id: string) => {
      assertSecretId(id);
      return store.secrets.providerCredentials[id];
    },
    set: async (id: string, value: string) => {
      assertSecretId(id);
      if (typeof value !== "string" || value.length === 0) throw new ProviderSettingsError("订阅密钥不能为空。", "invalid_api_key");
      await mutate(store, credentials => {
        if (credentials[id] === value) return false;
        credentials[id] = value;
        return true;
      });
    },
    delete: async (id: string) => {
      assertSecretId(id);
      await mutate(store, credentials => {
        if (credentials[id] === undefined) return false;
        delete credentials[id];
        return true;
      });
    },
  });
}
