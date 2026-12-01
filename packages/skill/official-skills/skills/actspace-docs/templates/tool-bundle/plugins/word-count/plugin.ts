import { definePlugin, defineTool, registerTool, toolError, toolText } from "@actspace/plugin-sdk";

// 改名字时：包文件夹名、package.json 的 name、manifest.json 的 id（custom.<包名>.<插件名>）、
// 这里的 PLUGIN_ID（custom.<包名>）要一起改，检查会对不上就报错。
const PLUGIN_ID = "custom.tool-bundle";

// 工具的名字要写进 manifest.json 的 contributions.tools。
const wordCount = defineTool({
  pluginId: PLUGIN_ID,
  name: "word_count",
  description: "统计一段文字的字符数、词数和行数。想知道一段文字有多长时调用，不用于读文件。",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", description: "要统计的文字" } },
    required: ["text"],
    additionalProperties: false,
  },
  // 纯计算，不碰文件、进程和网络，所以可以每次直接放行。
  // 不写 permission 时，每次调用都会询问用户；会读写文件、执行进程或联网的工具不要写 "allow"。
  permission: "allow",
  execute: (args) => {
    const text = args.text;
    if (typeof text !== "string") return toolError("INVALID_ARGUMENT", "text 必须是字符串。");
    const words = text.split(/\s+/).filter((word) => word !== "").length;
    const lines = text === "" ? 0 : text.split("\n").length;
    return toolText(`字符数 ${text.length}，词数 ${words}，行数 ${lines}`);
  },
});

// 插件入口：Host 加载插件时调用 apply。注册的工具会在插件停用时自动注销。
export const apply = definePlugin((ctx) => {
  registerTool(ctx, wordCount);
});
