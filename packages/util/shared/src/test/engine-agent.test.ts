import { describe, expect, it } from "vitest";
import { BUILTIN_ENGINE_AGENT_IDS, isEngineAgent } from "../space/agent";

describe("engine Agent identity", () => {
  it("keeps the two built-in identities stable and recognizes engine records", () => {
    expect(BUILTIN_ENGINE_AGENT_IDS).toEqual({ "claude-code": "agt_claude-code", codex: "agt_codex" });
    expect(isEngineAgent({})).toBe(false);
    expect(isEngineAgent({ engine: "claude-code" })).toBe(true);
    expect(isEngineAgent({ engine: "codex" })).toBe(true);
  });
});
