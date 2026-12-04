import { defineBuiltinPluginManifest, validatePluginManifest } from "@actspace/cordis-adapter";
const builtin = defineBuiltinPluginManifest({display: {title: "文本登记表", description: "管理发给模型的文本条目，每套 harness 一份", scope: "global", defaultEnabled: true, canDisable: false}, pluginId: "actspace.context-texts", version: "0.1.0", name: "文本登记表", entry: {entryId: "context.texts", behavior: "./plugin.js"}, config: {}, host: {required: [], optional: []}, frontend: null, injects: ["actspace.host.context-texts"], contributions: {services: ["context.texts"], tools: [], prompts: [], events: []}});
export const manifest = validatePluginManifest({
  ...builtin,
  behaviors: builtin.behaviors.map(behavior => ({
    ...behavior,
    contracts: {
      configValidator: "./validate.js",
      services: { provides: (behavior.provides ?? []).map(id => ({ id, version: 1 })), requires: (behavior.injects ?? []).map(id => ({ id, version: 1 })) },
      events: { provides: [], requires: [] },
    },
  })),
});
