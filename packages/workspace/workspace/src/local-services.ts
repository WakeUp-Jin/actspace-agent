import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  ACTSPACE_SERVICE_IDS,
  getService,
  provideService,
  serviceKey,
  type CordisContext,
} from "@actspace/cordis-adapter";
import {
  registerBrowserMethods,
  BrowserBridgeService,
  createNodeBrowserCapability,
  BROWSER_TOOLS_HOST_PORT,
} from "@actspace/tool-browser";
import { registerSkillMethods } from "@actspace/skill";
import { registerBundleMethods, type BundleOptions, type PluginBundleInspector } from "@actspace/harness-control";
import { registerEngineMethods } from "@actspace/engine-driver";
import { registerPythonMethods, PythonRuntimeService, resolveDesktopPythonRuntime } from "@actspace/python-runtime";
import type { Registry } from "@actspace/host-methods";
import type { ServiceSettingsSnapshot } from "@actspace/shared/host-protocol";
import type { WorkspaceOptions } from "./plugin.js";

type Edits = PluginBundleInspector & { setBundleEnabled: NonNullable<BundleOptions["setBundleEnabled"]> };
export type LocalServices = {
  browser?: BrowserBridgeService;
  python?: PythonRuntimeService;
  skills?: Parameters<typeof registerSkillMethods>[1]["packageSkills"];
  homeDir?: string;
};
export function installLocalServices(
  ctx: CordisContext,
  registry: Registry,
  options: WorkspaceOptions,
  resolve: (root?: string) => Promise<string>,
) {
  const {
    roots: { dataRoot },
    local,
  } = options;
  const settings = getService(ctx, serviceKey<{ snapshot(): ServiceSettingsSnapshot }>("actspace.host.settings"));
  const resourcesPath =
    "resourcesPath" in process && typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const bundledRoot =
    resourcesPath && !process.env.ACTSPACE_DEV_APP_ID
      ? join(resourcesPath, "app", "browser-components")
      : join(process.cwd(), "dist", "browser-components");
  const browser = local?.browser ?? new BrowserBridgeService({ dataRoot, bundledRoot });
  const python =
    local?.python ??
    new PythonRuntimeService({
      runtime: resolveDesktopPythonRuntime({
        packaged: !!resourcesPath,
        resourcesPath,
        repoRoot: process.cwd(),
        env: process.env,
      }),
      dataRoot,
    });
  const capability = createNodeBrowserCapability({
    ready: true,
    get socketPath() {
      return browser.socketPath;
    },
    isAllowed: () => browser.isBrowserAllowed(),
  });
  browser.setBrowserDisposer(async () => capability.dispose?.());
  browser.setTurnTerminator(async (s, t) => capability.endTurn?.(s, t));
  provideService(ctx, BROWSER_TOOLS_HOST_PORT, capability);
  ctx.effect?.(
    () => async () => {
      browser.dispose();
      await capability.dispose?.();
      await python.settle();
    },
    "local-services",
  );
  ctx.effect?.(() => registerBrowserMethods(registry, browser), "browser.methods");
  ctx.effect?.(() => registerPythonMethods(registry, python), "python.methods");
  const runtime = () =>
    getService(
      ctx,
      serviceKey<{ pluginEdits(): Promise<Edits>; engineRunnable(id: "codex" | "claude-code"): Promise<boolean> }>(
        ACTSPACE_SERVICE_IDS.agentRuntime,
      ),
    );
  ctx.effect?.(
    () => registerEngineMethods(registry, (id) => runtime()?.engineRunnable(id) ?? Promise.resolve(false)),
    "engine.methods",
  );
  ctx.effect?.(
    () =>
      registerSkillMethods(registry, {
        dataRoot,
        homeDir: local?.homeDir ?? homedir(),
        resolve,
        get packageSkills() {
          const texts = getService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID));
          return (
            local?.skills ??
            texts
              ?.snapshot()
              .bundles.flatMap(({ name, root, skills }) =>
                root ? (skills ?? []).map(({ path }) => ({ bundle: name, root, path })) : [],
              )
          );
        },
        get disabled() {
          return settings?.snapshot().settings.skills.disabled ?? [];
        },
      }),
    "skill.methods",
  );
  const customDisabled = () => settings?.snapshot().settings.tools.customPluginsDisabled === true;
  const edits = () => {
    const agent = runtime();
    if (!agent) throw new Error("Agent runtime unavailable");
    return agent.pluginEdits();
  };
  ctx.effect?.(
    () =>
      registerBundleMethods(registry, {
        inspector: edits,
        customDisabled,
        customDisabledAtStart: customDisabled(),
        setBundleEnabled: async (bundle, enabled) => (await edits()).setBundleEnabled(bundle, enabled),
      }),
    "plugin-bundles",
  );
}
