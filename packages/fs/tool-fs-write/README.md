# filesystem-write

`@actspace/tool-fs-write` 拥有 edit_file、write_file、delete_file 的工具定义、注册和 lifecycle。

公开入口：`.`、`./manifest`、`./plugin`。

Windows 下目标被短暂占用时，`write_file` 和 `edit_file` 只重试同目录临时文件的最终替换。重试前复核已授权路径和目标文件状态，发生变化就中止。

文件实现在本包 `node-ports.ts`，随 Harness 产物打包；Host 只通过可选的能力授予 `actspace.host.filesystem`（`@actspace/tool-runtime` 的 `FilesystemHostGrant`）给根目录和 artifact 解析，没有授予时工具注册但报告能力不可用。

详细契约见 [Tool 插件边界](../../../docs/design-docs/agent-plugin-runtime/agent-tool-plugin-boundaries.md)。
