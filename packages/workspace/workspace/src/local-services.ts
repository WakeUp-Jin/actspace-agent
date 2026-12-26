import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { homedir } from "node:os";
import {
  ACTSPACE_SERVICE_IDS,
  getService,
  serviceKey,
  type CordisContext,
} from "@actspace/cordis-adapter";
import { registerSkillMethods } from "@actspace/skill";
import { registerBundleMethods, type BundleOptions, type PluginBundleInspector } from "@actspace/harness-control";
import { registerEngineMethods } from "@actspace/engine-driver";
import { registerPythonMethods, PythonRuntimeService, resolveDesktopPythonRuntime } from "@actspace/python-runtime";
import type { Registry } from "@actspace/host-methods";
import type { ServiceSettingsSnapshot } from "@actspace/shared/host-protocol";
import type { WorkspaceOptions } from "./plugin.js";

type Edits = PluginBundleInspector & { setBundleEnabled: NonNullable<BundleOptions["setBundleEnabled"]> };
export type LocalServices = {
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
  ctx.effect?.(() => () => python.settle(), "local-services");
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
