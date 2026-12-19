import { describe, expect, it } from "vitest";
import { BootDiagnostics } from "../index.js";

describe("BootDiagnostics", () => {
  it("redacts credential-like keys at any depth and leaves other details alone", () => {
    const diagnostics = new BootDiagnostics();
    const item = diagnostics.record({
      severity: "error", code: "plugin.failed", message: "boom",
      details: { apiKey: "sk-1", nested: [{ Authorization: "Bearer x", url: "https://example.com" }], session_token: "t", count: 2 },
    });
    expect(item.details).toEqual({ apiKey: "[REDACTED]", nested: [{ Authorization: "[REDACTED]", url: "https://example.com" }], session_token: "[REDACTED]", count: 2 });
    expect(JSON.stringify(diagnostics.snapshot())).not.toMatch(/sk-1|Bearer x/);
  });

  it("defaults provenance and details, and hands out frozen records", () => {
    const diagnostics = new BootDiagnostics();
    const item = diagnostics.record({ severity: "info", code: "boot.ready", message: "ready" });
    expect(item).toMatchObject({ provenance: { source: "boot" }, details: {} });
    expect(Object.isFrozen(item)).toBe(true);
    const snapshot = diagnostics.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    diagnostics.record({ severity: "warning", code: "later", message: "later" });
    expect(snapshot).toHaveLength(1);
    expect(diagnostics.snapshot()).toHaveLength(2);
  });
});
