// @actspace/plugin-sdk：自写插件取用 Host 能力的唯一入口。六类能力各一个文件：
//   tool.ts           注册工具（definePlugin、defineTool、registerTool、toolText、toolError）
//   tool-hooks.ts     工具运行时的三个干预点
//   loop-hooks.ts     Loop 的五个干预点
//   notifications.ts  通知事件（观察与发出）
//   context-source.ts 上下文来源
//   services.ts       服务的提供与取用
// 只转发 Host 已有的类型和服务，不在这里新增 Host 能力。
export * from "./tool.js";
export * from "./tool-hooks.js";
export * from "./loop-hooks.js";
export * from "./notifications.js";
export * from "./context-source.js";
export * from "./services.js";
