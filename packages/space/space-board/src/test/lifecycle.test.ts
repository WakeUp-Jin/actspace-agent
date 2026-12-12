import { describe, expect, it } from "vitest";
import { createBoardSkeleton } from "../service.js";

describe("space-board skeleton", () => {
  it("answers an unimplemented method with a clear error", async () => {
    const service = createBoardSkeleton() as unknown as Record<string, (...args: unknown[]) => unknown>;
    const names = Object.keys(service).filter((name) => name !== "observe");
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      let failure: unknown;
      try {
        await service[name]!();
      } catch (error) {
        failure = error;
      }
      expect(failure, name).toMatchObject({ code: "NOT_IMPLEMENTED" });
    }
  });
});
