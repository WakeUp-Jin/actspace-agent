import { describe, expect, it } from "vitest";
import { AgentRuntimeError, isAgentRuntimeError } from "../index.js";

describe("isAgentRuntimeError", () => {
  it("recognizes the error by shape, including a copy of the class from another bundle", () => {
    class CopiedAgentRuntimeError extends Error {
      override readonly name = "AgentRuntimeError" as const;
      constructor(readonly code: string, message: string) { super(message); }
    }
    expect(isAgentRuntimeError(new AgentRuntimeError("TURN_ABORTED", "x"))).toBe(true);
    expect(isAgentRuntimeError(new CopiedAgentRuntimeError("TURN_ABORTED", "x"))).toBe(true);
    expect(isAgentRuntimeError(new Error("x"))).toBe(false);
    expect(isAgentRuntimeError({ name: "AgentRuntimeError" })).toBe(false);
    expect(isAgentRuntimeError(null)).toBe(false);
  });
});
