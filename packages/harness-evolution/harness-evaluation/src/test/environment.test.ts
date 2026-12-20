import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { evaluationEnvironment } from "../environment.js";
import { ensureCloudArchive, evaluationArchives } from "../resources.js";

it("Harbor 使用 HTTP 代理，模型连接只进入环境，容器回环地址重新定位", () => {
  const model = { model: "m", provider: "custom", api: "anthropic-messages" as const, baseUrl: "https://example.invalid", apiKey: "secret", authScheme: "bearer" as const, proxyUrl: "http://127.0.0.1:7897" };
  const result = evaluationEnvironment({ http_proxy: "http://127.0.0.1:7897", all_proxy: "socks5://127.0.0.1:7897" }, { current: model, candidate: model });
  expect(result.env.all_proxy).toBe("http://127.0.0.1:7897");
  expect(result.env.ACTSPACE_EVAL_CURRENT_AUTH_SCHEME).toBe("bearer");
  expect(result.env.ACTSPACE_EVAL_CURRENT_API_KEY).toBe("secret");
  expect(result.env.ACTSPACE_EVAL_CURRENT_PROXY_URL).toBe("http://host.docker.internal:7897");
  const external = { ...model, proxyUrl: "https://proxy.example:7897" };
  const cloud = evaluationEnvironment({}, { current: external, candidate: external }, "modal");
  expect(cloud.env.ACTSPACE_EVAL_CURRENT_PROXY_URL).toBe(external.proxyUrl);
  expect(evaluationEnvironment({ all_proxy: "socks5://localhost:1" }).env.all_proxy).toBeUndefined();
});

it.each(["localhost", "127.0.0.1", "127.8.9.10", "[::1]"])("云端只给宿主保留回环代理 %s", host => {
  const url = "http://" + host + ":7897";
  const source = { https_proxy: url, ALL_PROXY: "socks5://localhost:7897", ACTSPACE_CONTAINER_PROXY_URL: url, LLM_PROXY_URL: url };
  const { env, containerProxy } = evaluationEnvironment(source, undefined, "modal");
  expect(env.https_proxy).toBe(url);
  expect(env.ALL_PROXY).toBe(url);
  expect(containerProxy).toBeUndefined();
  expect(env.ACTSPACE_CONTAINER_PROXY_URL).toBeUndefined();
  const explicit = { provider: "test", model: "m", api: "anthropic-messages" as const, apiKey: "key", baseUrl: "https://example.invalid", proxyUrl: url };
  expect(() => evaluationEnvironment(source, { current: explicit, candidate: explicit }, "modal")).toThrow("模型代理");
  expect(evaluationEnvironment({ http_proxy: "http://proxy.example:7897" }, undefined, "modal").env.ACTSPACE_CONTAINER_PROXY_URL).toBe("http://proxy.example:7897");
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

it("开发版按架构分目录找命令行包；发布版只有一份，两种架构都用它，旧版本留下的分目录包不算", async () => {
  const root = await mkdtemp(join(tmpdir(), "evaluation-archives-"));
  try {
    const packageScript = join(root, "package.mjs");
    await writeFile(packageScript, "process.exit(1)");
    const resources = { archiveRoot: join(root, "archives"), adapter: join(root, "adapter.py"), packageScript };
    const shared = join(resources.archiveRoot, "actspace-agent.tar.gz");
    const own = (arch: string) => join(resources.archiveRoot, `linux-${arch}`, "actspace-agent.tar.gz");
    expect(await evaluationArchives(resources)).toEqual({});
    await mkdir(join(resources.archiveRoot, "linux-arm64"), { recursive: true });
    await writeFile(own("arm64"), "arm64");
    expect(await evaluationArchives(resources)).toEqual({ arm64: own("arm64") });
    expect(await ensureCloudArchive(resources, {})).toBe(false);
    await mkdir(join(resources.archiveRoot, "linux-x64"));
    await writeFile(own("x64"), "x64");
    expect(await evaluationArchives(resources)).toEqual({ arm64: own("arm64"), x64: own("x64") });
    await writeFile(shared, "");
    expect(await evaluationArchives(resources)).toEqual({ arm64: own("arm64"), x64: own("x64") });
    await writeFile(shared, "portable");
    expect(await evaluationArchives(resources)).toEqual({ arm64: shared, x64: shared });
    await rm(join(resources.archiveRoot, "linux-arm64"), { recursive: true });
    await rm(join(resources.archiveRoot, "linux-x64"), { recursive: true });
    expect(await evaluationArchives(resources)).toEqual({ arm64: shared, x64: shared });
    // 已经有 x64 能用的包，不调用打包脚本（这里的脚本一跑就失败）。
    expect(await ensureCloudArchive(resources, {})).toBe(true);
    expect(await readdir(resources.archiveRoot)).toEqual(["actspace-agent.tar.gz"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const SEVEN = { MODAL_TOKEN_ID: "env-modal-id", MODAL_TOKEN_SECRET: "env-modal-secret", DAYTONA_API_KEY: "env-daytona-key", DAYTONA_API_URL: "https://env.invalid", DAYTONA_SERVER_URL: "x", DAYTONA_JWT_TOKEN: "x", DAYTONA_ORGANIZATION_ID: "x" };

it.each(["local", "modal", "daytona"] as const)("环境变量里的七个云端变量在 %s 都不会带进评估", place => {
  const { env, secrets } = evaluationEnvironment({ ...SEVEN, PATH: "/bin" }, undefined, place);
  for (const name of Object.keys(SEVEN)) expect(env[name]).toBeUndefined();
  expect(env.PATH).toBe("/bin");
  expect(secrets).toEqual([]);
});

it("Modal 的登录信息写进环境并进入脱敏清单，Daytona 的地址写进环境但不进清单", () => {
  const modal = evaluationEnvironment(SEVEN, undefined, "modal", { modal: { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" }, daytona: { apiKey: "dtn_fake_000000000" } });
  expect(modal.env).toMatchObject({ MODAL_TOKEN_ID: "ak-FAKE-0000000000", MODAL_TOKEN_SECRET: "as-FAKE" });
  expect(modal.env.DAYTONA_API_KEY).toBeUndefined();
  expect(modal.secrets).toEqual(["ak-FAKE-0000000000", "as-FAKE"]);
  const daytona = evaluationEnvironment(SEVEN, undefined, "daytona", { modal: { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" }, daytona: { apiKey: "dtn_fake_000000000", apiUrl: "https://daytona.example/api" } });
  expect(daytona.env).toMatchObject({ DAYTONA_API_KEY: "dtn_fake_000000000", DAYTONA_API_URL: "https://daytona.example/api" });
  expect(daytona.env.MODAL_TOKEN_ID).toBeUndefined();
  expect(daytona.secrets).toEqual(["dtn_fake_000000000"]);
  expect(evaluationEnvironment({}, undefined, "local", { modal: { tokenId: "a", tokenSecret: "b" } }).env.MODAL_TOKEN_ID).toBeUndefined();
});
