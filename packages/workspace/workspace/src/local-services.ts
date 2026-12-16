import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  ACTSPACE_SERVICE_IDS,
  containNotification,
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
  const settings = getService(ctx, serviceKey<{
    snapshot(): ServiceSettingsSnapshot;
    disabledBundles(): readonly string[];
    setBundleDisabled(bundle: string, disabled: boolean): Promise<void>;
  }>("actspace.host.settings"));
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
  let ready = false;
  const capability = createNodeBrowserCapability({
    ready: true,
    get socketPath() {
      return browser.socketPath;
    },
    prepareTurn: async () => {
      if (ready) await browser.getStatus();
    },
    isAllowed: () => ready && browser.isBrowserAllowed(),
  });
  browser.setBrowserDisposer(async () => capability.dispose?.());
  browser.setTurnTerminator(async (s, t) => capability.endTurn?.(s, t));
  provideService(ctx, BROWSER_TOOLS_HOST_PORT, capability);
  // Journal termination covers completion, cancellation and failure. A fork may
  // replay a parent's turn id, so only release the transport of the owning session.
  const offTurn = ctx.on?.("session/event", containNotification(ctx, function (
    this: { sessionId?: string } | undefined,
    event: { type: string; data?: { turnId?: string } },
  ) {
    if (event.type === "turn/end" && this?.sessionId && event.data?.turnId) {
      return browser.endTurn(this.sessionId, event.data.turnId);
    }
  }));
  const markReady = () => { ready = true; browser.setRuntimeReady(true); };
  const offReady = registry.onProfileReady?.(markReady);
  if (!offReady) markReady();
  ctx.effect?.(
    () => async () => {
      offReady?.();
      if (typeof offTurn === "function") offTurn();
      if (ready) browser.setRuntimeReady(false);
      ready = false;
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
        disabledBundles: () => settings?.disabledBundles() ?? [],
        setBundleDisabled: (name, disabled) => {
          if (!settings) throw new Error("Settings unavailable");
          return settings.setBundleDisabled(name, disabled);
        },
        customDisabled,
        customDisabledAtStart: customDisabled(),
        setBundleEnabled: async (bundle, enabled) => {
          let editor: Edits;
          try { editor = await edits(); }
          catch { return { application: "rejected", nextStep: "插件编辑服务尚未就绪，请稍后重试。" }; }
          return editor.setBundleEnabled(bundle, enabled);
        },
      }),
    "plugin-bundles",
  );
}
