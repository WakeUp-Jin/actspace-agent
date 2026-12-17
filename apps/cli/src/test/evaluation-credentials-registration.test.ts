import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EVALUATION_CREDENTIALS_HOST_PORT_ID, type EvaluationCredentialsPort } from "@actspace/shared";
import { ServiceSettings } from "@actspace/agent-host";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { bootCli } from "../runtime-v2/host-adapter";

it("CLI 启动把评估登录信息端口挂进 Host 服务表，读到的是设置里保存的值", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-eval-credentials-"));
  const workspace = join(root, "workspace"); await mkdir(workspace);
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  const writer = await ServiceSettings.open(root, async () => {});
  try {
    await writer.port("evaluation").set("modal-token-id", "ak-FAKE");
    await writer.port("evaluation").set("modal-token-secret", "as-FAKE");
    await writer.dispose();
    const settings = await ServiceSettings.readOnly(root);
    const booted = await bootCli({ settings, kind: "cli-run", dataRoot: join(root, "data"), workspace, permissionMode: "default", mock: true, env: {} });
    try {
      const port = booted.profile.context.get!(EVALUATION_CREDENTIALS_HOST_PORT_ID) as EvaluationCredentialsPort;
      expect(await port.read()).toEqual({ modal: { tokenId: "ak-FAKE", tokenSecret: "as-FAKE" } });
    } finally { await booted.profile.shutdown(); await settings.dispose(); }
  } finally { setRuntimeLoaderForTest(); await rm(root, { recursive: true, force: true }); }
}, 60_000);
