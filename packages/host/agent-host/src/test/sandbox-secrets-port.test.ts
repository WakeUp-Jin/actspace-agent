import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SANDBOX_HOST_PORT_ID } from "@actspace/sandbox";
import { createNodeSandboxHostServices, createNodeToolHostServices, resolveNodeHostWindowsSandboxPath } from "../node-ports/tool-host-services.js";

describe("Host sandbox port and the secrets file", () => {
  it("builds the secrets path from the Host's dataRoot, for the sandbox-only and the full tool services", () => {
    const sandboxOnly = createNodeSandboxHostServices({ dataRoot: "/data/actspace" })[SANDBOX_HOST_PORT_ID];
    expect(sandboxOnly.secretsPath).toBe("/data/actspace/secrets.json");
    const full = createNodeToolHostServices({ dataRoot: "/data/actspace", workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", model: "default", readArtifact: vi.fn() })[SANDBOX_HOST_PORT_ID];
    expect(full.secretsPath).toBe("/data/actspace/secrets.json");
  });
  it("locates the packaged Windows backend from the service directory without a desktop override", () => {
    const root = resolve("应用 目录/resources");
    const packaged = join(root, "app/service/dist/runtime-v2");
    const checkout = join(root, "apps/cli/dist/runtime-v2");
    const target = "sandbox-components/win32-x64/wxc-exec.exe";
    const explicit = join(root, "override", target);
    const supported = process.platform === "win32" && process.arch === "x64";
    expect(resolveNodeHostWindowsSandboxPath({}, root, packaged)).toBe(supported ? join(root, "app", target) : undefined);
    expect(resolveNodeHostWindowsSandboxPath({}, root, checkout)).toBe(supported ? join(root, "dist", target) : undefined);
    expect(resolveNodeHostWindowsSandboxPath({ ACTSPACE_WINDOWS_SANDBOX_PATH: explicit }, root, packaged)).toBe(supported ? explicit : undefined);
  });
});
