import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceSettings, HostAdmin } from "../../../packages/host/agent-host/dist/index.js";
import { ModelConnectionsService } from "../../../packages/llm/llm-service/dist/model-connections.js";
import { ProviderNetworkService } from "../../../packages/llm/llm-service/dist/provider-network.js";

const MARKER = "actspace-acceptance-fixture-v1";
const LABEL = "Acceptance Fixture";

/** Refuses an existing non-fixture profile before loading any settings or secrets. */
export async function seedSettings(dataRoot: string, baseUrl: string) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname)) throw new Error("Fixture provider must be local");
  await mkdir(dataRoot, { recursive: true });
  const marker = join(dataRoot, ".acceptance-fixture");
  const marked = await readFile(marker, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (marked !== MARKER) {
    for (const file of ["settings.json", "service-settings.json", "secrets.json"]) {
      const exists = await access(join(dataRoot, file)).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; });
      if (exists) throw new Error("Refusing to seed an existing non-fixture profile");
    }
    await writeFile(marker, MARKER, { flag: "wx", mode: 0o600 });
  }
  const admin = new HostAdmin(dataRoot, async () => { throw new Error("Fixture is offline"); }, { launch: "command" });
  await admin.open();
  const network = new ProviderNetworkService();
  try {
    const settings = await ServiceSettings.open(dataRoot, () => admin.assertOwned());
    const service = () => new ModelConnectionsService(settings, network, settings.revision);
    let connection = service().list().connections.find(item => item.label === LABEL);
    if (!connection) {
      const created = await service().create({ templateId: "custom", label: LABEL, protocol: "openai-completions", baseUrl,
        apiKey: "synthetic-acceptance-credential", models: ["fixture-main", "fixture-alternate"].map(apiModel => ({
          apiModel, providerFacts: { label: apiModel, contextWindow: 32768, maxOutput: 4096, input: ["text", "image"],
            thinking: { levels: ["off", "low", "medium", "high"], default: "medium" } },
        })),
      });
      if (!created.ok) throw new Error(created.error.message);
      connection = created.view.connections.find(item => item.connectionId === created.connectionId);
    } else {
      const updated = await service().update({ connectionId: connection.connectionId, baseUrl });
      if (!updated.ok) throw new Error(updated.error.message);
    }
    const model = connection?.models.find(item => item.apiModel === "fixture-main")?.key;
    if (!model || connection?.models.length !== 2) throw new Error("Fixture model configuration is incomplete");
    const binding = { model, thinking: null };
    const result = await service().updatePurposes({ chat: binding, utility: binding });
    if (!result.ok) throw new Error(result.error.message);
    return result.view;
  } finally { await network.dispose(); await admin.close(); }
}
