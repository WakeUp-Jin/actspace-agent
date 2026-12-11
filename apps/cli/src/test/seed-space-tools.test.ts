import { describe, expect, it } from "vitest";
import { seedDisabledPlugins } from "@actspace/runtime";

describe("server seed and Space tools", () => {
  it("loads space-tools (session_history) and space-remote (the four Space tools) together", () => {
    const off = seedDisabledPlugins();
    expect(off).not.toContain("space-tools");
    expect(off).not.toContain("space-remote");
  });
});
