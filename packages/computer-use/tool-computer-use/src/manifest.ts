import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
import { COMPUTER_USE_CAPABILITY, COMPUTER_USE_PLUGIN_ID, COMPUTER_USE_TOOL } from "@actspace/computer-use";
import { COMPUTER_USE_RENDERER_ID } from "@actspace/shared";

export const manifest = defineBuiltinPluginManifest({
  display: { title: "操控电脑", description: "让视觉模型观察并操控你选定的 Mac 窗口，默认在后台操作", scope: "session", defaultEnabled: false, canDisable: true },
  pluginId: COMPUTER_USE_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Computer Use",
  entry: { entryId: "tools.computer-use", behavior: "./plugin.js", required: false },
  host: { required: [COMPUTER_USE_CAPABILITY], optional: ["approval"] },
  frontend: { required: false, rendererKeys: [COMPUTER_USE_RENDERER_ID] },
  injects: ["tools.runtime", "session.runtime", "context.texts"],
  contributions: { services: ["tools.computer-use"], tools: [COMPUTER_USE_TOOL], prompts: [], events: [] },
});
