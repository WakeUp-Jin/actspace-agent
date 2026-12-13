import { expect, it } from "vitest";
import { CordisContextClass, getService, type CordisContext } from "@actspace/cordis-adapter";
import { LLM_HOST_PORT } from "@actspace/llm-service";
import { AgentScope, scopeContext } from "@actspace/scope";
import { RUNTIME_CORDIS_HOST_PORT } from "../service-keys.js";
import { apply } from "./cordis-entry.js";

it("shares LLM execution with each Harness and reserves model administration for the Host", async () => {
  const root = new CordisContextClass();
  const ctx = root as CordisContextClass & CordisContext;
  const routes: unknown[] = [], modelSettings = { revision: "test" };
  root.provide(RUNTIME_CORDIS_HOST_PORT.id, { services: {
    [LLM_HOST_PORT.id]: { routes, credentials: {}, modelSettings },
  } });
  const scope = new AgentScope("harness");
  try {
    await apply(ctx);
    const harness = scopeContext(ctx, scope.scopeKey);
    expect(getService(ctx, LLM_HOST_PORT)?.modelSettings).toBe(modelSettings);
    expect(getService(harness, LLM_HOST_PORT)?.routes).toBe(routes);
    expect(getService(harness, LLM_HOST_PORT)?.modelSettings).toBeUndefined();
    expect(getService(ctx, LLM_HOST_PORT)?.modelSettings).toBe(modelSettings);
  } finally {
    await scope.dispose();
    await root.fiber.dispose();
  }
});
