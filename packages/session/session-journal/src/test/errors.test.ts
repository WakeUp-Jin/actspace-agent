import { describe, expect, it } from "vitest";
import { isSessionError, SessionDurabilityFailure, SessionError } from "../index.js";

describe("isSessionError", () => {
  it("recognizes session errors by shape, including a copy of the class from another bundle", () => {
    class CopiedSessionError extends Error {
      override readonly name = "SessionError";
      constructor(readonly code: string, message: string) { super(message); }
    }
    expect(isSessionError(new SessionError("INVALID_EVENT", "x"))).toBe(true);
    expect(isSessionError(new CopiedSessionError("SESSION_WRITER_LOCKED", "x"))).toBe(true);
    expect(isSessionError(new SessionDurabilityFailure("b", 3, new Error("disk")))).toBe(true);
    expect(isSessionError(new Error("x"))).toBe(false);
    expect(isSessionError({ name: "SessionError", code: 1 })).toBe(false);
    expect(isSessionError(undefined)).toBe(false);
  });
});
