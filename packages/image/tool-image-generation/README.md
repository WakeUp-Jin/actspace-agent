# image-generation

`@actspace/tool-image-generation` 拥有 generate_image 的工具定义、注册和 lifecycle。

公开入口：`.`、`./manifest`、`./plugin`。

Host port 为 `actspace.host.tools.image-generation`；factory 只创建本包资源。

供应商地址与设置页一致，使用 HTTPS，本机的 `localhost`、`127.0.0.1` 和 `[::1]` 也允许 HTTP。供应商返回的图片链接仍只从公网 HTTPS 地址下载。

详细契约见 [Tool 插件边界](../../../docs/design-docs/agent-plugin-runtime/agent-tool-plugin-boundaries.md)。
