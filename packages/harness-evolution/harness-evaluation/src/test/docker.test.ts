import "./node-commands.js";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { prepareDockerEvaluation } from "../docker.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "evaluation-docker-"));
  roots.push(root);
  const bin = join(root, "bin");
  await mkdir(bin);
  const command = join(bin, "docker.cjs");
  await writeFile(
    command,
    'if (process.argv[2] === "info") console.log(process.env.FIXTURE_ARCH); else if (process.env.FIXTURE_PLUGIN_FAIL === process.argv[2]) process.exit(1);',
  );
  return { root, env: { FIXTURE_BIN: bin, HOME: root, FIXTURE_ARCH: "aarch64" } };
}
it("配置按 Docker 服务端 arm64 / x64 / Modal / Daytona 生成，无代理不创建目录", async () => {
  const f = await fixture();
  for (const arch of ["arm64", "aarch64", "x86_64"]) {
    const result = await prepareDockerEvaluation({
      place: "local",
      env: { ...f.env, FIXTURE_ARCH: arch },
      resultDir: join(f.root, "unused"),
    });
    expect(result.environment).toEqual(arch === "x86_64" ? { type: "docker" } : { type: "docker", force_build: true });
    expect(result.env.DOCKER_CONFIG).toBeUndefined();
    await result.cleanup();
  }
  for (const place of ["modal", "daytona"] as const) {
    const cloud = await prepareDockerEvaluation({
      place,
      env: { PATH: "" },
      resultDir: join(f.root, "unused"),
      containerProxy: "http://proxy",
    });
    expect(cloud.environment).toEqual({ type: place });
  }
  expect(await stat(join(f.root, "unused")).catch(() => undefined)).toBeUndefined();
});
it("临时配置保留认证、上下文和插件，注入代理并清理，原文件不变；空配置和失败也清理", async () => {
  const f = await fixture();
  const source = join(f.root, ".docker");
  await mkdir(join(source, "contexts"), { recursive: true });
  await writeFile(join(source, "contexts", "marker"), "context");
  const original = {
    currentContext: "desktop-linux",
    credsStore: "desktop",
    auths: { registry: { auth: "fixture" } },
    cliPluginsExtraDirs: ["/extra"],
    proxies: { default: { noProxy: "local" }, other: { httpProxy: "other" } },
  };
  await writeFile(join(source, "config.json"), JSON.stringify(original));
  const options = {
    place: "local" as const,
    env: f.env,
    resultDir: join(f.root, "results"),
    containerProxy: "http://host.docker.internal:7897",
  };
  const result = await prepareDockerEvaluation(options);
  const directory = result.env.DOCKER_CONFIG!;
  const config = JSON.parse(await readFile(join(directory, "config.json"), "utf8"));
  expect(config).toMatchObject({
    ...original,
    cliPluginsExtraDirs: config.cliPluginsExtraDirs,
    proxies: { default: { noProxy: "local", httpProxy: options.containerProxy, httpsProxy: options.containerProxy } },
  });
  expect(config.cliPluginsExtraDirs).toEqual([resolve("/extra"), join(source, "cli-plugins")]);
  expect(await readFile(join(directory, "contexts/marker"), "utf8")).toBe("context");
  expect(JSON.parse(await readFile(join(source, "config.json"), "utf8"))).toEqual(original);
  await result.cleanup();
  expect(await stat(directory).catch(() => undefined)).toBeUndefined();
  await rm(join(source, "config.json"));
  const empty = await prepareDockerEvaluation(options);
  await empty.cleanup();
  await expect(
    prepareDockerEvaluation({ ...options, env: { ...f.env, FIXTURE_PLUGIN_FAIL: "compose" } }),
  ).rejects.toThrow("compose");
  expect(await readdir(options.resultDir)).toEqual([]);
  expect(await readFile(join(source, "contexts/marker"), "utf8")).toBe("context");
});
