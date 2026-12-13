import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MODEL_CONNECTION_HOST_PORT_ID, type ModelConnectionPort } from "@actspace/shared";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { bootCli } from "../runtime-v2/host-adapter";

it("CLI 启动把按模型连接端口挂进 Host 服务表，只用密钥插件里显式配置的模型", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-replay-connection-"));
  const workspace = join(root, "workspace"); await mkdir(workspace);
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  try {
    const { configureModels, ServiceSettings } = await import("@actspace/agent-host");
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
