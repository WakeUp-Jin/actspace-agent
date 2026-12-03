import { defineBuiltinPluginManifest, validatePluginManifest } from "@actspace/cordis-adapter";
const builtin = defineBuiltinPluginManifest({display: {title: "上下文文件", description: "加载插件包里的上下文文件", scope: "session", defaultEnabled: true, canDisable: false}, pluginId: "actspace.context-files", version: "0.1.0", name: "上下文文件", entry: {entryId: "context.files", behavior: "./plugin.js"}, config: { bundles: [] }, host: {required: [], optional: []}, frontend: null, injects: ["context.texts", "actspace.host.session"], contributions: {services: [], tools: [], prompts: [], events: []}});
export const manifest = validatePluginManifest({
  ...builtin,
  behaviors: builtin.behaviors.map(behavior => ({
    ...behavior,
    contracts: {
      configValidator: "./validate.js",
      services: { provides: [], requires: (behavior.injects ?? []).map(id => ({ id, version: 1 })) },
      events: { provides: [], requires: [] },
    },
  })),
});
