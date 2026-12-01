import { describe, expect, it, vi } from "vitest";
import { SANDBOX_HOST_PORT_ID } from "@actspace/sandbox";
import { createNodeSandboxHostServices, createNodeToolHostServices } from "../node-ports/tool-host-services.js";

describe("Host sandbox port and the secrets file", () => {
  it("builds the secrets path from the Host's dataRoot, for the sandbox-only and the full tool services", () => {
    const sandboxOnly = createNodeSandboxHostServices({ dataRoot: "/data/actspace" })[SANDBOX_HOST_PORT_ID];
    expect(sandboxOnly.secretsPath).toBe("/data/actspace/secrets.json");
    const full = createNodeToolHostServices({ dataRoot: "/data/actspace", workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", model: "default", readArtifact: vi.fn() })[SANDBOX_HOST_PORT_ID];
    expect(full.secretsPath).toBe("/data/actspace/secrets.json");
  });
});
