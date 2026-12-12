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
  const config = { schemaVersion: 1, dataRoot: "./data", listen: { address: "127.0.0.1", port: 4317 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: "." }] };
  await writeFile(file, JSON.stringify(config));
  expect((await readHostConfig(file)).dataRoot).toBe(join(root, "data"));

  await writeFile(file, JSON.stringify({ ...config, unknown: true })); await expect(readHostConfig(file)).rejects.toThrow("fields");
  await writeFile(file, JSON.stringify({ ...config, listen: { address: "0.0.0.0", port: 4317 } }));
  expect((await readHostConfig(file, "systemd")).listen.address).toBe("0.0.0.0");
  await writeFile(file, JSON.stringify({ ...config, providers: [{ id: "p", models: ["m", "m"] }] }));
  await expect(readHostConfig(file)).rejects.toThrow("fields");
  await writeFile(file, JSON.stringify({ ...config, workspaces: [{ id: "a/b", name: "Main", path: "." }] }));
  await expect(readHostConfig(file)).rejects.toThrow("identifier");
  await writeFile(file, JSON.stringify({ ...config, defaultModel: "p/missing" })); await expect(readHostConfig(file)).rejects.toThrow("fields");
});
it("resolves webRoot against the config dir and requires an existing directory", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "host-webroot-"))); roots.push(root);
  const file = join(root, "host.json"); await mkdir(join(root, "dist"));
  await writeFile(join(root, "plain.txt"), "x");
  const config = { schemaVersion: 1, dataRoot: "./data", listen: { address: "127.0.0.1", port: 4317 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: "." }] };
  await writeFile(file, JSON.stringify({ ...config, webRoot: "./dist" })); expect((await readHostConfig(file)).webRoot).toBe(join(root, "dist"));
  await writeFile(file, JSON.stringify(config)); expect("webRoot" in await readHostConfig(file)).toBe(false);
  await writeFile(file, JSON.stringify({ ...config, webRoot: "./nope" })); await expect(readHostConfig(file)).rejects.toThrow("webRoot must be an existing directory");
  await writeFile(file, JSON.stringify({ ...config, webRoot: "./plain.txt" })); await expect(readHostConfig(file)).rejects.toThrow("webRoot must be an existing directory");
});
it("reads the master switch for self-written plugin bundles: off unless true, and only a boolean", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-switch-")); roots.push(root);
  const file = join(root, "host.json");
  const config = { schemaVersion: 1, dataRoot: "./data", listen: { address: "127.0.0.1", port: 4317 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: "." }] };
  const read = async (extra: object) => { await writeFile(file, JSON.stringify({ ...config, ...extra })); return readHostConfig(file); };
  expect((await read({})).customPluginsDisabled).toBeUndefined();
  expect((await read({ customPluginsDisabled: false })).customPluginsDisabled).toBeUndefined();
  expect((await read({ customPluginsDisabled: true })).customPluginsDisabled).toBe(true);
  await expect(read({ customPluginsDisabled: "yes" })).rejects.toThrow("customPluginsDisabled");
});
it("starts without any provider: no model, no defaultModel, optional hostName and hand ceiling", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-hand-")); roots.push(root);
  const file = join(root, "host.json");
  const base = { schemaVersion: 1, dataRoot: "./data", listen: { address: "0.0.0.0", port: 4317 }, workspaces: [{ id: "main", name: "Main", path: "." }] };
  const read = async (extra: object) => { await writeFile(file, JSON.stringify({ ...base, ...extra })); return readHostConfig(file); };
  const hand = await read({});
  expect(hand.providers).toEqual([]);
  expect(hand.defaultModel).toBeUndefined();
  expect(hand.allowedOrigins).toEqual([]);
  await expect(read({ providers: [] })).rejects.toThrow("fields");
  expect((await read({ hostName: "ubuntu-dev", hand: { permissionCeiling: "full-access" } })).hand).toEqual({ permissionCeiling: "full-access" });
  await expect(read({ defaultModel: "p/m" })).rejects.toThrow("fields");
  await expect(read({ hand: { permissionCeiling: "root" } })).rejects.toThrow("permissionCeiling");
  await expect(read({ providers: [{ id: "p", type: "openai-completions", baseUrl: "https://example.com", keyEnv: "FIXTURE_KEY", models: ["m"] }] })).rejects.toThrow("fields");
});

it.each([["*"], ["http://1.2.3.4:4318"], ["https://app.example"]])("accepts web origin %s", async origin => {
  const root = await mkdtemp(join(tmpdir(), "host-origin-config-")); roots.push(root);
  const file = join(root, "host.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, dataRoot: ".", listen: { address: "0.0.0.0", port: 4317 }, allowedOrigins: [origin], workspaces: [{ id: "main", name: "Main", path: "." }] }));
  expect((await readHostConfig(file, "systemd")).allowedOrigins).toEqual([origin]);
});
it.each(["http://1.2.3.4:4318/", "ftp://x", "*.example.com", "not a url", "https://user:pass@app.example", "https://app.example?q=1"])("rejects invalid web origin %s", async origin => {
  const root = await mkdtemp(join(tmpdir(), "host-origin-config-")); roots.push(root);
  const file = join(root, "host.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, dataRoot: ".", listen: { address: "0.0.0.0", port: 4317 }, allowedOrigins: [origin], workspaces: [{ id: "main", name: "Main", path: "." }] }));
  await expect(readHostConfig(file)).rejects.toThrow('Origins must be "*" or exact http(s) origins');
});
it("accepts a system-selected port and never reuses a public server address manually", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-launch-")); roots.push(root);
  const file = join(root, "host.json");
  const base = { schemaVersion: 1, dataRoot: ".", allowedOrigins: ["*"], workspaces: [{ id: "main", name: "Main", path: "." }] };
  for (const port of [0, 4317]) {
    await writeFile(file, JSON.stringify({ ...base, listen: { address: "0.0.0.0", port } }));
    expect(await readHostConfig(file)).toMatchObject({ listen: { address: "127.0.0.1", port }, allowedOrigins: [] });
    expect((await readHostConfig(file, "desktop")).listen).toEqual({ address: "127.0.0.1", port: 0 });
    expect((await readHostConfig(file, "systemd")).listen).toEqual({ address: "0.0.0.0", port });
  }
  for (const port of [-1, 65536, 0.5]) {
    await writeFile(file, JSON.stringify({ ...base, listen: { address: "127.0.0.1", port } }));
    await expect(readHostConfig(file)).rejects.toThrow("port");
  }
});
