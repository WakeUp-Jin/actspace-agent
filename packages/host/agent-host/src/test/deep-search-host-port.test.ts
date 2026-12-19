import { afterEach, describe, expect, it, vi } from "vitest";
import { DEEP_SEARCH_HOST_PORT_ID } from "@actspace/tool-deep-search";
import { createNodeToolHostServices, createUnavailableToolHostServices } from "../node-ports/tool-host-services.js";

afterEach(() => { vi.unstubAllEnvs(); });

async function port(flag: string, key: string) {
  const { ServiceSettings } = await import("@actspace/settings");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(tmpdir() + "/actspace-port-");
  const store = await ServiceSettings.readOnly(root);
  const current = store.snapshot().settings;
  current.tools.deepseekDeepSearchEnabled = flag === "1";
  await store.dispose();
  await rm(root, { recursive: true });
  const read = vi.fn(() => key);
  const settings = { current, read };
  const host = createNodeToolHostServices({ settings, workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", model: "default", readArtifact: vi.fn() })[DEEP_SEARCH_HOST_PORT_ID];
  return { host, read };
}

describe("CLI and remote Host deep search port", () => {
  it.each([
    ["1", "fixture-ds", true],
    ["1", "", true],
    ["0", "fixture-ds", false],
    ["", "", false],
  ])("ACTSPACE_DEEPSEEK_DEEP_SEARCH=%j with key %j → available %s", async (flag, key, expected) => {
    vi.stubEnv("ACTSPACE_DEEPSEEK_DEEP_SEARCH", flag);
    vi.stubEnv("DEEPSEEK_API_KEY", "ignored");
    const { host, read } = await port(flag, key);
    expect(host.available()).toBe(expected);
    const ports = await host.createPorts(() => "");
    expect(read).not.toHaveBeenCalled();
    if (!expected || !key) expect(await ports.deep_search!({ question: "q" }, { signal: new AbortController().signal, reportProgress: () => {} } as never)).toMatchObject({ failure: { code: "DEEP_SEARCH_UNAVAILABLE" } });
  });

  it("is not provided by the unavailable tool services", () => {
    expect(createUnavailableToolHostServices()).not.toHaveProperty(DEEP_SEARCH_HOST_PORT_ID);
  });
});
