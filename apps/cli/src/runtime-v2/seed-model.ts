import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { HostSetModelInput } from "@actspace/shared/host-protocol";
import { readEnvFile, removeEnvFileValue, setEnvFileValue } from "./seed-home";

/** The part of the Host package this file needs; the Host package is ESM, so the CLI hands the loaded module in. */
export type HostConfigReader = Pick<typeof import("@actspace/agent-host"), "readHostConfig">;
type RawProvider = { id: string; type: string; baseUrl: string; keyEnv: string; models: string[]; authScheme?: string };
export type RawHostConfig = { providers?: RawProvider[]; defaultModel?: string } & Record<string, unknown>;

export function defaultKeyEnv(providerId: string): string { return `${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`; }

export async function readRawHostConfig(configPath: string): Promise<RawHostConfig> {
  return JSON.parse(await readFile(configPath, "utf8")) as RawHostConfig;
}

/**
 * The one way the model configuration is written (`model add` and `host.setModel` share it): validates the whole new
 * configuration, key included, against a temporary file; then stores the key in the secrets file, replaces the real file,
 * and finally drops the keys of providers that are gone. A rejected configuration changes nothing.
 */
export async function commitModelConfig(input: {
  configPath: string; envPath: string; reader: HostConfigReader;
  /** Environment the validation sees: the secrets file plus the process environment. */
  known: NodeJS.ProcessEnv;
  next: RawHostConfig;
  key?: { name: string; value: string };
  dropKeyEnvs?: readonly string[];
}): Promise<void> {
  const temp = `${input.configPath}.new-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(input.next, null, 2)}\n`, { mode: 0o600 });
  try {
    await input.reader.readHostConfig(temp, { ...input.known, ...(input.key === undefined ? {} : { [input.key.name]: input.key.value }) });
    if (input.key !== undefined) await setEnvFileValue(input.envPath, input.key.name, input.key.value);
    await rename(temp, input.configPath);
  } catch (error) { await rm(temp, { force: true }); throw error; }
  for (const name of input.dropKeyEnvs ?? []) await removeEnvFileValue(input.envPath, name);
}

/**
 * `host.setModel` for a Host started from the seed: replaces the whole model configuration with one provider and one model
 * (design agent-seed-deploy-and-remote-model.md 5.1), or removes it (`null`) so the server is a hand again.
 * A configuration the Host would not start with comes back as `{ ok: false, reason }`; file system failures are thrown.
 */
export function createHostModelWriter(options: { configPath: string; envPath: string; reader: HostConfigReader; env?: NodeJS.ProcessEnv }) {
  return {
    async write(model: HostSetModelInput | null): Promise<{ ok: true } | { ok: false; reason: string }> {
      const raw = await readRawHostConfig(options.configPath);
      const oldKeyEnvs = (raw.providers ?? []).map(provider => provider.keyEnv);
      const { providers: _providers, defaultModel: _defaultModel, ...rest } = raw;
      let next: RawHostConfig, keyEnv: string | undefined;
      if (model === null) next = { ...rest, providers: [] };
      else {
        keyEnv = defaultKeyEnv(model.providerId);
        const provider: RawProvider = { id: model.providerId, type: model.type, baseUrl: model.baseUrl, keyEnv, models: [model.model], ...(model.authScheme === undefined ? {} : { authScheme: model.authScheme }) };
        next = { ...rest, providers: [provider], defaultModel: `${model.providerId}/${model.model}` };
      }
      try {
        await commitModelConfig({
          configPath: options.configPath, envPath: options.envPath, reader: options.reader, next,
          known: { ...await readEnvFile(options.envPath), ...(options.env ?? process.env) },
          ...(model === null ? {} : { key: { name: keyEnv!, value: model.key } }),
          dropKeyEnvs: oldKeyEnvs.filter(name => name !== keyEnv),
        });
        return { ok: true };
      } catch (error) {
        // The Host's own validation throws plain errors; anything with a code (file system, permissions) is a Host fault, not the caller's.
        if (error instanceof Error && (error as NodeJS.ErrnoException).code === undefined && !(error instanceof SyntaxError)) return { ok: false, reason: error.message };
        throw error;
      }
    },
  };
}
