import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { evaluationEnvironment } from "../environment.js";
import { ensureCloudArchive } from "../resources.js";

it("Harbor 使用 HTTP 代理，模型连接只进入环境，容器回环地址重新定位", () => {
  const model = { model: "m", provider: "custom", api: "anthropic-messages" as const, baseUrl: "https://example.invalid", apiKey: "secret", authScheme: "bearer" as const, proxyUrl: "http://127.0.0.1:7897" };
  const result = evaluationEnvironment({ http_proxy: "http://127.0.0.1:7897", all_proxy: "socks5://127.0.0.1:7897" }, { current: model, candidate: model });
  expect(result.env.all_proxy).toBe("http://127.0.0.1:7897");
  expect(result.env.ACTSPACE_EVAL_CURRENT_AUTH_SCHEME).toBe("bearer");
  expect(result.env.ACTSPACE_EVAL_CURRENT_API_KEY).toBe("secret");
  expect(result.env.ACTSPACE_EVAL_CURRENT_PROXY_URL).toBe("http://host.docker.internal:7897");
  const external = { ...model, proxyUrl: "https://proxy.example:7897" };
  const cloud = evaluationEnvironment({}, { current: external, candidate: external }, "cloud");
  expect(cloud.env.ACTSPACE_EVAL_CURRENT_PROXY_URL).toBe(external.proxyUrl);
  expect(evaluationEnvironment({ all_proxy: "socks5://localhost:1" }).env.all_proxy).toBeUndefined();
});

it.each(["localhost", "127.0.0.1", "127.8.9.10", "[::1]"])("云端只给宿主保留回环代理 %s", host => {
  const url = "http://" + host + ":7897";
  const source = { https_proxy: url, ALL_PROXY: "socks5://localhost:7897", ACTSPACE_CONTAINER_PROXY_URL: url, LLM_PROXY_URL: url };
  const { env, containerProxy } = evaluationEnvironment(source, undefined, "cloud");
  expect(env.https_proxy).toBe(url);
  expect(env.ALL_PROXY).toBe(url);
  expect(containerProxy).toBeUndefined();
  expect(env.ACTSPACE_CONTAINER_PROXY_URL).toBeUndefined();
  const explicit = { provider: "test", model: "m", api: "anthropic-messages" as const, apiKey: "key", baseUrl: "https://example.invalid", proxyUrl: url };
  expect(() => evaluationEnvironment(source, { current: explicit, candidate: explicit }, "cloud")).toThrow("模型代理");
  expect(evaluationEnvironment({ http_proxy: "http://proxy.example:7897" }, undefined, "cloud").env.ACTSPACE_CONTAINER_PROXY_URL).toBe("http://proxy.example:7897");
});

it("用现有打包参数补齐 x64 包，失败时清理临时文件，有包后不再打包", async () => {
  const root = await mkdtemp(join(tmpdir(), "evaluation-archive-"));
  try {
    const archiveRoot = join(root, "archives");
    const packageScript = join(root, "package.mjs");
    const resources = { archiveRoot, adapter: join(root, "adapter.py"), packageScript };
    await writeFile(packageScript, "process.exit(1)");
    expect(await ensureCloudArchive(resources, {})).toBe(false);
    expect(await readdir(archiveRoot)).toEqual([]);
    await writeFile(packageScript, `
      import { mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const [portable, option, output] = process.argv.slice(2);
      if (portable !== "--linux-portable" || option !== "--out-dir") process.exit(1);
      mkdirSync(output);
      writeFileSync(join(output, "actspace-agent.tar.gz"), "portable");
    `);
    expect(await ensureCloudArchive(resources, {})).toBe(true);
    expect(await readdir(archiveRoot)).toEqual(["linux-x64"]);
    expect(await readFile(join(archiveRoot, "linux-x64/actspace-agent.tar.gz"), "utf8")).toBe("portable");
    await rm(packageScript);
    expect(await ensureCloudArchive(resources, {})).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
