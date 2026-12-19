import { afterEach, describe, expect, it, vi } from "vitest";
import { DOCUMENT_HOST_PORT_ID } from "@actspace/tool-document";
import { createNodeToolHostServices, createUnavailableToolHostServices } from "../node-ports/tool-host-services.js";

afterEach(() => { vi.unstubAllEnvs(); });

async function port(flag: string, key: string) {
  const { ServiceSettings } = await import("@actspace/settings");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(tmpdir() + "/actspace-port-");
  const store = await ServiceSettings.readOnly(root);
  const current = store.snapshot().settings;
  current.tools.deepseekDocumentEnabled = flag === "1";
  await store.dispose();
  await rm(root, { recursive: true });
  const read = vi.fn(() => key);
  const settings = { current, read };
  const host = createNodeToolHostServices({ settings, workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", model: "default", readArtifact: vi.fn() })[DOCUMENT_HOST_PORT_ID];
  return { host, read };
}

describe("CLI and remote Host document port", () => {
  it.each([
    ["1", "fixture-ds", true],
    ["1", "", true],
    ["0", "fixture-ds", false],
    ["", "", false],
  ])("ACTSPACE_DEEPSEEK_DOCUMENT=%j with key %j → available %s", async (flag, key, expected) => {
    vi.stubEnv("ACTSPACE_DEEPSEEK_DOCUMENT", flag);
    vi.stubEnv("DEEPSEEK_API_KEY", "ignored");
    const { host, read } = await port(flag, key);
    expect(host.available()).toBe(expected);
    const ports = await host.createPorts(() => "");
    expect(read).not.toHaveBeenCalled();
    if (!expected || !key) expect(await ports.read_document!({ path: "a.pdf" }, { signal: new AbortController().signal, reportProgress: () => {} } as never)).toMatchObject({ failure: { code: "DOCUMENT_UNAVAILABLE" } });
  });

  it("is not provided by the unavailable tool services", () => {
    expect(createUnavailableToolHostServices()).not.toHaveProperty(DOCUMENT_HOST_PORT_ID);
  });
});
