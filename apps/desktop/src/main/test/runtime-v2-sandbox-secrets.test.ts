import { describe, expect, it, vi } from "vitest";
import { SANDBOX_HOST_PORT_ID } from "@actspace/sandbox";
import type { DesktopRuntimeModelPort } from "../runtime-v2/model-port";
import { createDesktopToolHostServices } from "../runtime-v2/tool-host-services";

const modelRuntime: DesktopRuntimeModelPort = {
  resolveMainModel: () => ({ ok: false, message: "not needed" }),
  resolveImageInspectionModel: () => ({ ok: false, message: "not needed" }),
  getToolEnvironment: () => ({ searchCredentials: {} }),
};

describe("Desktop sandbox port", () => {
  it("denies the secrets file under the home directory (dataRoot)", () => {
    const services = createDesktopToolHostServices({ workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", modelRuntime, readArtifact: vi.fn(), dataRoot: "/data/actspace" });
    expect(services[SANDBOX_HOST_PORT_ID].secretsPath).toBe("/data/actspace/secrets.json");
  });
});
