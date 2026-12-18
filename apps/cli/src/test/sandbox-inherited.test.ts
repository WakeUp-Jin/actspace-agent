import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { runCommand } from "../runtime-v2/run";
import { startFakeOpenAi } from "./fake-openai";

beforeEach(() => { setRuntimeLoaderForTest(() => import("@actspace/runtime")); });
afterEach(() => { setRuntimeLoaderForTest(); });

async function shellSummary(sandboxInherited: boolean): Promise<string> {
  const windows = process.platform === "win32";
  const model = await startFakeOpenAi([{ tool: windows ? "pwsh" : "bash", arguments: { command: windows ? "Write-Output probe" : "echo probe", intent: "Probe the sandbox" } }, { text: "done" }]);
  const root = await mkdtemp(join(tmpdir(), "actspace-cli-inherit-"));
  try {
    const workspace = await mkdtemp(join(root, "work-"));
    const dataDir = await mkdtemp(join(root, "data-"));
    const { configureModels } = await import("@actspace/agent-host");
    await configureModels(dataDir, { id: "fake", key: "test-key", type: "openai-completions", baseUrl: model.url, models: ["fixture"] });
    const result = await runCommand(
      { input: "run probe", workspace, dataDir, permissionMode: "full-access", permissionModeExplicit: true, outputFormat: "json", mock: false, sandboxInherited },
    );
    expect(result).toMatchObject({ ok: true, finalText: "done" });
    return model.toolResults().join("\n");
  } finally {
    await model.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

it("marks the native shell as inherited only when the launcher passes --sandbox-inherited", async () => {
  const inherited = await shellSummary(true);
  expect(inherited).toContain("probe");
  expect(inherited).toContain("sandboxed=false, sandbox=inherited");
  expect(await shellSummary(false)).not.toContain("sandbox=inherited");
}, 60_000);
