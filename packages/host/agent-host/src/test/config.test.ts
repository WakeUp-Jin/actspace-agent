import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, realpath, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readHostConfig } from "../config.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
it("validates configured paths, provider references, unknown fields and a plain public listen address", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-config-")); roots.push(root);
  const file = join(root, "host.json");
  const config = { schemaVersion: 1, dataRoot: "./data", listen: { address: "127.0.0.1", port: 4317 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: "." }], providers: [{ id: "p", type: "openai-completions", baseUrl: "https://example.com", keyEnv: "FIXTURE_KEY", models: ["m"] }], defaultModel: "p/m" };
  await writeFile(file, JSON.stringify(config));
  expect((await readHostConfig(file, { FIXTURE_KEY: "secret" })).dataRoot).toBe(join(root, "data"));
  await expect(readHostConfig(file, {})).rejects.toThrow("Missing provider credential");
  await writeFile(file, JSON.stringify({ ...config, unknown: true })); await expect(readHostConfig(file)).rejects.toThrow("fields");
  await writeFile(file, JSON.stringify({ ...config, listen: { address: "0.0.0.0", port: 4317 } }));
  expect((await readHostConfig(file, { FIXTURE_KEY: "secret" })).listen.address).toBe("0.0.0.0");
  await writeFile(file, JSON.stringify({ ...config, providers: [{ ...config.providers[0], models: ["m", "m"] }] }));
  await expect(readHostConfig(file, { FIXTURE_KEY: "secret" })).rejects.toThrow("duplicate provider model");
  await writeFile(file, JSON.stringify({ ...config, workspaces: [{ id: "a/b", name: "Main", path: "." }] }));
  await expect(readHostConfig(file, { FIXTURE_KEY: "secret" })).rejects.toThrow("identifier");
  await writeFile(file, JSON.stringify({ ...config, defaultModel: "p/missing" })); await expect(readHostConfig(file, { FIXTURE_KEY: "secret" })).rejects.toThrow("defaultModel");
});
it("resolves webRoot against the config dir and requires an existing directory", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "host-webroot-"))); roots.push(root);
  const file = join(root, "host.json"); await mkdir(join(root, "dist"));
  await writeFile(join(root, "plain.txt"), "x");
  const config = { schemaVersion: 1, dataRoot: "./data", listen: { address: "127.0.0.1", port: 4317 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: "." }], providers: [{ id: "p", type: "openai-completions", baseUrl: "https://example.com", keyEnv: "FIXTURE_KEY", models: ["m"] }], defaultModel: "p/m" };
  const env = { FIXTURE_KEY: "secret" };
  await writeFile(file, JSON.stringify({ ...config, webRoot: "./dist" })); expect((await readHostConfig(file, env)).webRoot).toBe(join(root, "dist"));
  await writeFile(file, JSON.stringify(config)); expect("webRoot" in await readHostConfig(file, env)).toBe(false);
  await writeFile(file, JSON.stringify({ ...config, webRoot: "./nope" })); await expect(readHostConfig(file, env)).rejects.toThrow("webRoot must be an existing directory");
  await writeFile(file, JSON.stringify({ ...config, webRoot: "./plain.txt" })); await expect(readHostConfig(file, env)).rejects.toThrow("webRoot must be an existing directory");
});
it("reads the master switch for self-written plugin bundles: off unless true, and only a boolean", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-switch-")); roots.push(root);
  const file = join(root, "host.json");
  const config = { schemaVersion: 1, dataRoot: "./data", listen: { address: "127.0.0.1", port: 4317 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: "." }], providers: [{ id: "p", type: "openai-completions", baseUrl: "https://example.com", keyEnv: "FIXTURE_KEY", models: ["m"] }], defaultModel: "p/m" };
  const read = async (extra: object) => { await writeFile(file, JSON.stringify({ ...config, ...extra })); return readHostConfig(file, { FIXTURE_KEY: "secret" }); };
  expect((await read({})).customPluginsDisabled).toBeUndefined();
  expect((await read({ customPluginsDisabled: false })).customPluginsDisabled).toBeUndefined();
  expect((await read({ customPluginsDisabled: true })).customPluginsDisabled).toBe(true);
  await expect(read({ customPluginsDisabled: "yes" })).rejects.toThrow("customPluginsDisabled");
});
it("starts without any provider: no model, no defaultModel, optional hostName and hand ceiling", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-hand-")); roots.push(root);
  const file = join(root, "host.json");
  const base = { schemaVersion: 1, dataRoot: "./data", listen: { address: "0.0.0.0", port: 4317 }, workspaces: [{ id: "main", name: "Main", path: "." }] };
  const read = async (extra: object) => { await writeFile(file, JSON.stringify({ ...base, ...extra })); return readHostConfig(file, {}); };
  const hand = await read({});
  expect(hand.providers).toEqual([]);
  expect(hand.defaultModel).toBeUndefined();
  expect(hand.allowedOrigins).toEqual([]);
  expect((await read({ providers: [] })).providers).toEqual([]);
  expect((await read({ hostName: "ubuntu-dev", hand: { permissionCeiling: "full-access" } })).hand).toEqual({ permissionCeiling: "full-access" });
  await expect(read({ defaultModel: "p/m" })).rejects.toThrow("defaultModel needs");
  await expect(read({ hand: { permissionCeiling: "root" } })).rejects.toThrow("permissionCeiling");
  await expect(read({ providers: [{ id: "p", type: "openai-completions", baseUrl: "https://example.com", keyEnv: "FIXTURE_KEY", models: ["m"] }] })).rejects.toThrow(/Missing provider credential|defaultModel/);
});

it.each([["*"], ["http://1.2.3.4:4318"], ["https://app.example"]])("accepts web origin %s", async origin => {
  const root = await mkdtemp(join(tmpdir(), "host-origin-config-")); roots.push(root);
  const file = join(root, "host.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, dataRoot: ".", listen: { address: "0.0.0.0", port: 4317 }, allowedOrigins: [origin], workspaces: [{ id: "main", name: "Main", path: "." }] }));
  expect((await readHostConfig(file)).allowedOrigins).toEqual([origin]);
});
it.each(["http://1.2.3.4:4318/", "ftp://x", "*.example.com", "not a url", "https://user:pass@app.example", "https://app.example?q=1"])("rejects invalid web origin %s", async origin => {
  const root = await mkdtemp(join(tmpdir(), "host-origin-config-")); roots.push(root);
  const file = join(root, "host.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, dataRoot: ".", listen: { address: "0.0.0.0", port: 4317 }, allowedOrigins: [origin], workspaces: [{ id: "main", name: "Main", path: "." }] }));
  await expect(readHostConfig(file)).rejects.toThrow('Origins must be "*" or exact http(s) origins');
});
it("skipMissingCredentials (host serve): a provider without its key is skipped and reported; none left means a hand", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-skip-")); roots.push(root);
  const file = join(root, "host.json");
  const provider = (id: string, keyEnv: string) => ({ id, type: "openai-completions", baseUrl: "https://example.com", keyEnv, models: ["m1", "m2"] });
  const base = { schemaVersion: 1, dataRoot: "./data", listen: { address: "0.0.0.0", port: 4317 }, workspaces: [{ id: "main", name: "Main", path: "." }] };
  const skipped: string[] = [];
  const read = async (extra: object, env: NodeJS.ProcessEnv) => {
    await writeFile(file, JSON.stringify({ ...base, ...extra }));
    return readHostConfig(file, env, { skipMissingCredentials: true, onSkippedProvider: (id, keyEnv) => skipped.push(`${id}:${keyEnv}`) });
  };
  const hand = await read({ providers: [provider("deepseek", "DEEPSEEK_API_KEY")], defaultModel: "deepseek/m1" }, {});
  expect(hand.providers).toEqual([]);
  expect(hand.defaultModel).toBeUndefined();
  expect(skipped).toEqual(["deepseek:DEEPSEEK_API_KEY"]);
  const rest = await read({ providers: [provider("a", "A_KEY"), provider("b", "B_KEY")], defaultModel: "a/m2" }, { B_KEY: "k" });
  expect(rest.providers.map(p => p.id)).toEqual(["b"]);
  expect(rest.defaultModel).toBe("b/m1");
  const kept = await read({ providers: [provider("a", "A_KEY"), provider("b", "B_KEY")], defaultModel: "b/m2" }, { B_KEY: "k" });
  expect(kept.defaultModel).toBe("b/m2");
  await expect(read({ providers: [provider("a", "A_KEY"), provider("a", "B_KEY")], defaultModel: "a/m1" }, { B_KEY: "k" })).rejects.toThrow("Duplicate provider id");
  await writeFile(file, JSON.stringify({ ...base, providers: [provider("deepseek", "DEEPSEEK_API_KEY")], defaultModel: "deepseek/m1" }));
  await expect(readHostConfig(file, {})).rejects.toThrow("Missing provider credential");
});

it("accepts authScheme on an anthropic-messages provider only, and only bearer or x-api-key", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-auth-scheme-")); roots.push(root);
  const file = join(root, "host.json");
  const read = async (provider: object) => {
    await writeFile(file, JSON.stringify({ schemaVersion: 1, dataRoot: "./data", listen: { address: "0.0.0.0", port: 4317 }, workspaces: [{ id: "main", name: "Main", path: "." }], defaultModel: "p/m", providers: [{ id: "p", baseUrl: "https://example.com", keyEnv: "FIXTURE_KEY", models: ["m"], ...provider }] }));
    return readHostConfig(file, { FIXTURE_KEY: "secret" });
  };
  expect((await read({ type: "anthropic-messages", authScheme: "bearer" })).providers[0]?.authScheme).toBe("bearer");
  expect((await read({ type: "anthropic-messages" })).providers[0]).not.toHaveProperty("authScheme");
  await expect(read({ type: "anthropic-messages", authScheme: "basic" })).rejects.toThrow("authScheme must be");
  await expect(read({ type: "openai-completions", authScheme: "bearer" })).rejects.toThrow("only applies to anthropic-messages");
});
