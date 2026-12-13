import { expect, it } from "vitest";
import { createSessionHeader, rewoundSessionHeader, validateSessionHeader } from "../header.js";

it("starts each session at zero and never wraps or inherits a history generation", () => {
  const initial = createSessionHeader({
    sessionId: "main", createdAt: "2026-12-12T00:00:00Z", lineage: null,
    createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "m", plugins: [], codecSetDigest: "c" },
  });
  const next = rewoundSessionHeader(initial);
  expect(initial.historyGeneration).toBe(0);
  expect(next.historyGeneration).toBe(1);
  expect(createSessionHeader({ ...next, sessionId: "fork" }).historyGeneration).toBe(0);
  for (const historyGeneration of [undefined, null, "0", -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => validateSessionHeader({ ...next, historyGeneration })).toThrow(/historyGeneration/);
  }
  expect(() => rewoundSessionHeader({ ...next, historyGeneration: Number.MAX_SAFE_INTEGER })).toThrow(/historyGeneration/);
});
