// Test service only. Expose a real ToolRuntime registration and swap it when
// the next catalog is requested. Judgment, approval and execution stay intact.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HandService } from "../../../packages/hand/hand-service/dist/service.js";

const catalog = HandService.prototype.tools;
const home = process.env.HOME;
let active, version = 0;
HandService.prototype.tools = async function () {
  const next = existsSync(join(home, "replace")) ? 2 : 1;
  if (next !== version) {
    version = next;
    const harness = await this.deps.acquire();
    try {
      await active?.dispose();
      active = harness.tools.register({
        definition: {
          name: "hand_fixture", pluginId: "test.fixture", description: "Fixture " + next,
          abiVersion: 2, definitionVersion: next, resultSchemaVersion: 1, modes: ["agent"],
          inputSchema: { type: "object", additionalProperties: false, properties: {} },
          concurrency: "exclusive", effects: [], sensitiveArgumentPaths: [],
        },
        permission: {
          extractResources: () => [],
          evaluate: () => ({ kind: "ask", reason: "Fixture " + next, risk: "medium" }),
        },
        executor: { execute: async () => {
          appendFileSync(join(home, "executed"), String(next));
          return { status: "completed", summary: "large", modelOutput: [{ type: "text", text: "a😀调用".repeat(30000) }] };
        } },
      });
      writeFileSync(join(home, "version"), String(next));
    } finally { await harness.release(); }
  }
  return catalog.call(this);
};
