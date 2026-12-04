// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsService, type SecretCrypto } from "../settings-service";

const crypto: SecretCrypto = { isAvailable: async () => true, encrypt: async (plain) => Buffer.from(plain), decrypt: async (cipher) => cipher.toString() };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function open(writeJson?: ConstructorParameters<typeof SettingsService>[0]["writeJson"]) {
  const root = await mkdtemp(join(tmpdir(), "actspace-subscription-secrets-"));
  roots.push(root);
  const service = new SettingsService({ dataRoot: root, crypto, ...(writeJson ? { writeJson } : {}) });
  await service.load();
  return { root, service };
}

describe("subscription secrets on the settings store", () => {
  it("keeps secrets in secrets.json (0600) under the whitelisted keys and never in settings.json", async () => {
    const { root, service } = await open();
    const secrets = service.subscriptionSecrets();
    await secrets.set("subscription:account:acc_1", "feishu-secret-value");
    await secrets.set("subscription:subscription:sub_1", "hook-secret-value");
    expect(await secrets.get("subscription:account:acc_1")).toBe("feishu-secret-value");
    const file = JSON.parse(await readFile(join(root, "secrets.json"), "utf8"));
    expect(file.providerCredentials).toMatchObject({ "subscription:account:acc_1": "feishu-secret-value", "subscription:subscription:sub_1": "hook-secret-value" });
    expect((await stat(join(root, "secrets.json"))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(root, "settings.json"), "utf8")).not.toContain("secret-value");
    // The next start reads the file back with the same store: the keys survive a reload.
    const reloaded = new SettingsService({ dataRoot: root, crypto });
    await reloaded.load();
    expect(await reloaded.subscriptionSecrets().get("subscription:account:acc_1")).toBe("feishu-secret-value");
    await secrets.delete("subscription:account:acc_1");
    expect(await secrets.get("subscription:account:acc_1")).toBeUndefined();
    expect(JSON.parse(await readFile(join(root, "secrets.json"), "utf8")).providerCredentials["subscription:account:acc_1"]).toBeUndefined();
  });

  it("serializes concurrent writes through the one settings queue and loses none", async () => {
    const { root, service } = await open();
    const secrets = service.subscriptionSecrets();
    await Promise.all(Array.from({ length: 20 }, (_, index) => secrets.set(`subscription:account:acc_${index}`, `value-${index}`)));
    const file = JSON.parse(await readFile(join(root, "secrets.json"), "utf8"));
    expect(Object.keys(file.providerCredentials)).toHaveLength(20);
  });

  it("refuses ids outside the whitelist, so secrets.json stays parseable", async () => {
    const { root, service } = await open();
    const secrets = service.subscriptionSecrets();
    for (const id of ["connection:x1y", "subscription:other:a", "subscription:account:", "subscription:account:a b", "openai"]) {
      await expect(secrets.set(id, "v")).rejects.toThrow();
      await expect(secrets.get(id)).rejects.toThrow();
    }
    await expect(secrets.set("subscription:account:a", "")).rejects.toThrow();
    const reloaded = new SettingsService({ dataRoot: root, crypto });
    await reloaded.load();
  });

  it("puts the in-memory value back when the write fails, without the value in the error", async () => {
    let failing = false;
    const { service } = await open(async (path, value, options) => {
      if (failing) throw new Error("disk full");
      const { writeJsonAtomic } = await import("../settings/atomic-io");
      return writeJsonAtomic(path, value, options);
    });
    const secrets = service.subscriptionSecrets();
    await secrets.set("subscription:account:a", "first");
    failing = true;
    const error = await secrets.set("subscription:account:a", "second-secret").catch((cause: unknown) => cause as Error);
    expect(String((error as Error).message)).not.toContain("second-secret");
    expect(await secrets.get("subscription:account:a")).toBe("first");
    await expect(secrets.delete("subscription:account:a")).rejects.toThrow();
    expect(await secrets.get("subscription:account:a")).toBe("first");
  });
});
