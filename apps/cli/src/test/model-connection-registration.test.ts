import { mkdtemp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { MODEL_CONNECTION_HOST_PORT_ID, type ModelConnectionPort } from "@actspace/shared";
import { configureModels, ServiceSettings } from "@actspace/agent-host";
import { NodeLlmAdapter } from "@actspace/agent-host/node-ports";
import { main } from "../cli";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { bootCli } from "../runtime-v2/host-adapter";

it("CLI 启动把按模型连接端口挂进 Host 服务表，只用密钥插件里显式配置的模型", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-replay-connection-"));
  const workspace = join(root, "workspace"); await mkdir(workspace);
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  try {
    await configureModels(root, { id: "custom", baseUrl: "https://fixture.invalid", key: "fixture", type: "anthropic-messages", models: ["original"] });
    const settings = await ServiceSettings.readOnly(root);
    const booted = await bootCli({ settings, kind: "cli-run", dataRoot: join(root, "data"), workspace, permissionMode: "default", mock: true, model: "original", env: { LLM_PROVIDER: "custom", LLM_API: "anthropic-messages", CUSTOM_API_KEY: "ignored", CUSTOM_BASE_URL: "https://fixture.invalid" } });
    try {
      const connection = booted.profile.context.get!(MODEL_CONNECTION_HOST_PORT_ID) as ModelConnectionPort;
      expect(await connection.resolveModel?.("original")).toMatchObject({ model: "original", provider: "custom", api: "anthropic-messages", apiKey: "fixture" });
      expect(await connection.resolveModel?.("unknown")).toBeUndefined();
    } finally { await booted.profile.shutdown(); await settings.dispose(); }
  } finally { setRuntimeLoaderForTest(); await rm(root, { recursive: true, force: true }); }
}, 60_000);

const env = {
  LLM_PROVIDER: "actspace_eval", LLM_API: "anthropic-messages",
  ACTSPACE_EVAL_API_KEY: "fixture-secret+only/in-memory", ACTSPACE_EVAL_BASE_URL: "https://fixture.invalid/v1",
  LLM_AUTH_SCHEME: "bearer", LLM_PROXY_URL: "http://host.docker.internal:8080",
};

it("同名连接以数据目录为准，环境变量不能给它添加模型", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-eval-stored-"));
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  try {
    await configureModels(root, { id: "custom", baseUrl: "https://stored.invalid", key: "stored", type: "openai-responses", models: ["original"] });
    const settings = await ServiceSettings.readOnly(root);
    const options = {
      settings, kind: "cli-run", dataRoot: root, workspace: root, permissionMode: "default", mock: false,
      env: { LLM_PROVIDER: "custom", LLM_API: "anthropic-messages", CUSTOM_API_KEY: "ignored", CUSTOM_BASE_URL: "https://fixture.invalid" },
    } as const;
    try {
      await expect(bootCli({ ...options, model: "custom/unknown" })).rejects.toThrow("Model unavailable or missing key.");
      const booted = await bootCli({ ...options, model: "original" });
      try {
        const port = booted.profile.context.get!(MODEL_CONNECTION_HOST_PORT_ID) as ModelConnectionPort;
        expect(await port.resolveModel?.("original")).toMatchObject({ provider: "custom", api: "openai-responses", apiKey: "stored" });
      } finally { await booted.profile.shutdown(); }
    } finally { await settings.dispose(); }
  } finally { setRuntimeLoaderForTest(); await rm(root, { recursive: true, force: true }); }
}, 60_000);

async function expectNoKey(root: string) {
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const bytes = await readFile(join(file.parentPath, file.name));
    expect(bytes.includes(env.ACTSPACE_EVAL_API_KEY), file.name).toBe(false);
    expect(bytes.includes(encodeURIComponent(env.ACTSPACE_EVAL_API_KEY)), file.name).toBe(false);
  }
}

it.each(["original", "actspace_eval/original"])("只用环境连接解析 %s，不写入设置", async model => {
  const root = await mkdtemp(join(tmpdir(), "cli-eval-model-"));
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  const settings = await ServiceSettings.readOnly(root);
  try {
    const booted = await bootCli({ settings, kind: "cli-run", dataRoot: root, workspace: root, permissionMode: "default", mock: false, model, env });
    try {
      const port = booted.profile.context.get!(MODEL_CONNECTION_HOST_PORT_ID) as ModelConnectionPort;
      const expected = {
        model: "original", provider: "actspace_eval", api: "anthropic-messages", apiKey: env.ACTSPACE_EVAL_API_KEY,
        baseUrl: env.ACTSPACE_EVAL_BASE_URL, authScheme: "bearer", proxyUrl: env.LLM_PROXY_URL,
      };
      expect(await port.resolveDefaultModel()).toEqual(expected);
      expect(await port.resolveModel?.("original")).toEqual(expected);
      expect(await port.resolveModel?.("actspace_eval/original")).toEqual(expected);
      expect(await port.resolveModel?.("unknown")).toBeUndefined();
      expect(await port.resolveModel?.("original", "other")).toBeUndefined();
      expect(settings.current.models.connections.actspace_eval).toBeUndefined();
    } finally { await booted.profile.shutdown(); }
    await expectNoKey(root);
  } finally { await settings.dispose(); setRuntimeLoaderForTest(); await rm(root, { recursive: true, force: true }); }
}, 60_000);

it("环境连接缺失或无效时保留原错误，不输出环境密钥", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-eval-invalid-"));
  const settings = await ServiceSettings.readOnly(root);
  try {
    for (const values of [{}, { ...env, LLM_API: undefined }, { ...env, ACTSPACE_EVAL_BASE_URL: "bad:" + env.ACTSPACE_EVAL_API_KEY }]) {
      await expect(bootCli({ settings, kind: "cli-run", dataRoot: root, workspace: root, permissionMode: "default", mock: false, model: "original", env: values }))
        .rejects.toThrow(/^Model unavailable or missing key\. Run actspace-agent model add --key-stdin\.$/);
    }
  } finally { await settings.dispose(); await rm(root, { recursive: true, force: true }); }
}, 60_000);

it("run --json 用环境连接派发请求，服务回显的密钥在记录前脱敏", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-eval-run-"));
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.stubEnv("HOME", root);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  let dispatched = false;
  const prepare = NodeLlmAdapter.prototype.prepare;
  vi.spyOn(NodeLlmAdapter.prototype, "prepare").mockImplementation(function (this: NodeLlmAdapter, ...args) {
    const { request } = prepare.apply(this, args);
    return {
      request,
      dispatch: async ({ credential }) => {
        dispatched = request.model === "original" && credential.apiKey === env.ACTSPACE_EVAL_API_KEY &&
          credential.baseUrl === env.ACTSPACE_EVAL_BASE_URL && credential.proxyUrl === env.LLM_PROXY_URL;
        throw new Error(`fixture denied ${credential.apiKey} ${encodeURIComponent(credential.apiKey ?? "")}`);
      },
    };
  });
  try {
    const code = await main(["run", "--model", "actspace_eval/original", "--workspace", root, "--data-dir", root,
      "--input", "hello", "--out", join(root, "out"), "--persist", "--json"]);
    const output = stdout.mock.calls.map(call => call[0]).join("");
    const log = output + stderr.mock.calls.map(call => call[0]).join("");
    expect(log).not.toContain(env.ACTSPACE_EVAL_API_KEY);
    expect(log).not.toContain(encodeURIComponent(env.ACTSPACE_EVAL_API_KEY));
    expect(dispatched).toBe(true);
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ ok: false, status: "failed" });
    await expectNoKey(root);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setRuntimeLoaderForTest();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
