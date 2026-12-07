import { createSecureContext } from "node:tls";
import { readFile, realpath, stat, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { constants } from "node:fs";
import { isRecord } from "@actspace/shared/host-protocol";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
export interface HostConfig {
  schemaVersion: 1; dataRoot: string; listen: { address: string; port: number };
  tls?: { cert: string; key: string }; allowedOrigins: string[]; webRoot?: string;
  workspaces: { id: string; name: string; path: string }[];
  /** 可以为空：没有模型的服务器是「手」（设计 agent-core-seed-and-hand.md 第 6 节）。 */
  providers: { id: string; type: "openai-completions" | "openai-responses" | "anthropic-messages"; baseUrl: string; keyEnv: string; models: string[]; authScheme?: "bearer" | "x-api-key" }[];
  /** 有 providers 时必填，没有 providers 时不能写。 */
  defaultModel?: string;
  /** 服务器的显示名字，默认取主机名。 */
  hostName?: string;
  /** 手模式的设置。 */
  hand?: { permissionCeiling: PermissionMode };
  /** 在种子清单之上增减内置 Harness 插件（条目 id）。自写插件不经过这里。 */
  plugins?: { enable?: string[]; disable?: string[] };
  /** The master switch for self-written plugin bundles (settings `tools.customPluginsDisabled` on the desktop): when true the Host starts the built-in Harness only. */
  customPluginsDisabled?: boolean;
}
function keys(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error("Invalid Host configuration fields");
}
function string(value: unknown): string { if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.length > 4096) throw new Error("Invalid Host configuration string"); return value; }
function identifier(value: unknown): string {
  const id = string(value);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) throw new Error("Invalid Host configuration identifier");
  return id;
}
/** `skipMissingCredentials`：只给 `host serve` 启动用。缺 key 的 provider 跳过（经 `onSkippedProvider` 报出），不报错；没剩 provider 就是「手」。 */
export type ReadHostConfigOptions = { skipMissingCredentials?: boolean; onSkippedProvider?: (providerId: string, keyEnv: string) => void };
export async function readHostConfig(file: string, env: NodeJS.ProcessEnv = process.env, options: ReadHostConfigOptions = {}): Promise<HostConfig> {
  const raw: unknown = JSON.parse(await readFile(file, "utf8"));
  keys(raw, ["schemaVersion", "dataRoot", "listen", "tls", "allowedOrigins", "webRoot", "workspaces", "providers", "defaultModel", "hostName", "hand", "plugins", "customPluginsDisabled"]);
  if (raw.schemaVersion !== 1) throw new Error("Unsupported Host configuration version");
  keys(raw.listen, ["address", "port"]);
  const address = string(raw.listen.address), port = raw.listen.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid listen port");
  const base = dirname(resolve(file)); let tls: HostConfig["tls"];
  if (raw.tls !== undefined) { keys(raw.tls, ["cert", "key"]); tls = { cert: resolve(base, string(raw.tls.cert)), key: resolve(base, string(raw.tls.key)) }; createSecureContext({ cert: await readFile(tls.cert), key: await readFile(tls.key) }); }
  const allowedOrigins = raw.allowedOrigins ?? [];
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some(origin => {
    if (origin === "*") return false;
    if (typeof origin !== "string") return true;
    try { const url = new URL(origin); return url.origin !== origin || !["http:", "https:"].includes(url.protocol); }
    catch { return true; }
  })) throw new Error('Origins must be "*" or exact http(s) origins');
  let webRoot: string | undefined;
  if (raw.webRoot !== undefined) {
    try { webRoot = await realpath(resolve(base, string(raw.webRoot))); if (!(await stat(webRoot)).isDirectory()) throw new Error(); await access(webRoot, constants.R_OK | constants.X_OK); }
    catch { throw new Error("webRoot must be an existing directory"); }
  }
  if (!Array.isArray(raw.workspaces) || !raw.workspaces.length) throw new Error("At least one workspace required");
  const workspaces: HostConfig["workspaces"] = [];
  for (const item of raw.workspaces) {
    keys(item, ["id", "name", "path"]); const path = await realpath(resolve(base, string(item.path)));
    if (!(await stat(path)).isDirectory()) throw new Error("Workspace must exist and be a directory");
    await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
    workspaces.push({ id: identifier(item.id), name: string(item.name), path });
  }
  if (new Set(workspaces.map(w => w.id)).size !== workspaces.length) throw new Error("Duplicate workspace id");
  if (raw.providers !== undefined && !Array.isArray(raw.providers)) throw new Error("providers must be a list");
  const skipped: string[] = [];
  const parsed: (HostConfig["providers"][number] | null)[] = (raw.providers ?? []).map((item: unknown) => {
    keys(item, ["id", "type", "baseUrl", "keyEnv", "models", "authScheme"]);
    if (!["openai-completions", "openai-responses", "anthropic-messages"].includes(String(item.type))) throw new Error("Invalid provider type");
    const baseUrl = string(item.baseUrl), url = new URL(baseUrl);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("Provider requires HTTPS or loopback");
    const keyEnv = string(item.keyEnv);
    if (!/^[A-Z_][A-Z0-9_]*$/.test(keyEnv)) throw new Error(`Missing provider credential environment variable: ${keyEnv}`);
    const missing = !env[keyEnv];
    if (missing && !options.skipMissingCredentials) throw new Error(`Missing provider credential environment variable: ${keyEnv}`);
    if (!Array.isArray(item.models) || !item.models.length) throw new Error("Provider models required");
    const models = item.models.map(string);
    if (models.some(model => model.length > 512) || new Set(models).size !== models.length) throw new Error("Invalid or duplicate provider model");
    if (item.authScheme !== undefined && item.authScheme !== "bearer" && item.authScheme !== "x-api-key") throw new Error("authScheme must be bearer or x-api-key");
    if (item.authScheme !== undefined && item.type !== "anthropic-messages") throw new Error("authScheme only applies to anthropic-messages providers");
    const id = identifier(item.id);
    if (missing) { skipped.push(id); options.onSkippedProvider?.(id, keyEnv); return null; }
    return { id, type: item.type as HostConfig["providers"][number]["type"], baseUrl, keyEnv, models, ...(item.authScheme === undefined ? {} : { authScheme: item.authScheme as "bearer" | "x-api-key" }) };
  });
  const providers = parsed.filter((provider): provider is HostConfig["providers"][number] => provider !== null);
  const providerIds = [...providers.map(p => p.id), ...skipped];
  if (new Set(providerIds).size !== providerIds.length) throw new Error("Duplicate provider id");
  if (raw.customPluginsDisabled !== undefined && typeof raw.customPluginsDisabled !== "boolean") throw new Error("customPluginsDisabled must be true or false");
  let defaultModel: string | undefined;
  const skippedDefault = skipped.length > 0 && typeof raw.defaultModel === "string" && skipped.some(id => (raw.defaultModel as string).startsWith(`${id}/`));
  if (providers.length === 0) { if (raw.defaultModel !== undefined && skipped.length === 0) throw new Error("defaultModel needs at least one provider"); }
  else if (skippedDefault) defaultModel = `${providers[0]!.id}/${providers[0]!.models[0]!}`;
  else {
    defaultModel = string(raw.defaultModel);
    if (!providers.some(p => p.models.some(m => `${p.id}/${m}` === defaultModel))) throw new Error("defaultModel must reference a configured provider/model");
  }
  const hostName = raw.hostName === undefined ? undefined : string(raw.hostName);
  let hand: HostConfig["hand"];
  if (raw.hand !== undefined) {
    keys(raw.hand, ["permissionCeiling"]);
    if (raw.hand.permissionCeiling !== "default" && raw.hand.permissionCeiling !== "full-access" && raw.hand.permissionCeiling !== "auto-review") throw new Error("hand.permissionCeiling must be default, full-access or auto-review");
    hand = { permissionCeiling: raw.hand.permissionCeiling };
  }
  let plugins: HostConfig["plugins"];
  if (raw.plugins !== undefined) {
    keys(raw.plugins, ["enable", "disable"]);
    const list = (value: unknown, name: string): string[] | undefined => {
      if (value === undefined) return undefined;
      if (!Array.isArray(value)) throw new Error(`plugins.${name} must be a list of plugin entry ids`);
      return value.map(string);
    };
    const enable = list(raw.plugins.enable, "enable"), disable = list(raw.plugins.disable, "disable");
    plugins = { ...(enable ? { enable } : {}), ...(disable ? { disable } : {}) };
  }
  const dataRoot = resolve(base, string(raw.dataRoot));
  let parent = dataRoot;
  for (;;) {
    try { const info = await stat(parent); if (!info.isDirectory()) throw new Error("Host data path is not a directory"); await access(parent, constants.W_OK | constants.X_OK); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(parent) === parent) throw error; parent = dirname(parent); }
  }
  return { schemaVersion: 1, dataRoot: resolve(base, string(raw.dataRoot)), listen: { address, port }, ...(tls ? { tls } : {}), allowedOrigins: allowedOrigins as string[], ...(webRoot ? { webRoot } : {}), workspaces, providers, ...(defaultModel === undefined ? {} : { defaultModel }), ...(hostName === undefined ? {} : { hostName }), ...(hand ? { hand } : {}), ...(plugins ? { plugins } : {}), ...(raw.customPluginsDisabled ? { customPluginsDisabled: true } : {}) };
}
