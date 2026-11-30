import { describe, expect, it } from "vitest";
import { isToolRuntimeError, ToolRuntimeError, type ToolFailure } from "../errors.js";

describe("isToolRuntimeError", () => {
  it("recognizes an error built by another copy of the class", () => {
    // Each tool plugin artifact bundles its own copy of ToolRuntimeError; instanceof fails across copies.
    class CopiedToolRuntimeError extends Error {
      override readonly name = "ToolRuntimeError";
      constructor(readonly failure: ToolFailure) { super(failure.message); }
    }
    const failure: ToolFailure = { code: "WORKSPACE_BOUNDARY_DENIED", message: "outside", retryable: false, phase: "guard" };
    const copied = new CopiedToolRuntimeError(failure);
    expect(copied instanceof ToolRuntimeError).toBe(false);
    expect(isToolRuntimeError(copied)).toBe(true);
    expect(isToolRuntimeError(new ToolRuntimeError(failure))).toBe(true);
    expect(new ToolRuntimeError(failure).name).toBe("ToolRuntimeError");
  });

  it("rejects values without the shape", () => {
    expect(isToolRuntimeError(new Error("x"))).toBe(false);
    expect(isToolRuntimeError({ name: "ToolRuntimeError" })).toBe(false);
    expect(isToolRuntimeError({ name: "ToolRuntimeError", failure: { message: "no code" } })).toBe(false);
    expect(isToolRuntimeError(null)).toBe(false);
  });
});
