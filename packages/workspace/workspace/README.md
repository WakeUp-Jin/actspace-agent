# @actspace/workspace

全局插件 `actspace.workspace` 提供 `workspace.service`。Host 注入 `actspace.host.workspace` 的根目录和会话根目录查询，插件登记工作区、Git 和代码审查方法。会话创建经 `prepare` 解析已登记的工作区，创建失败时撤销本次创建的工作树。

- 文件访问先核对登记目录或持久会话目录，再核对实际路径。客户端选择目录后调用 `workspaces.register`。在系统中打开文件仍由客户端完成。
- 文本复制按 `HOST_LIMITS.copyTextBytes` 校验整个文件。Markdown 大文件先申请写入，再按偏移传输和核对每块 SHA-256，最后验证目标、长度和整份摘要。取消、超时和断线回收暂存。
- 审查通过独立 Worker 运行 Git，刷新发布 `reviewChanged`。随插件卸载关闭 Worker、撤销登记和订阅。
- `local-services.ts` 在全局上下文一次装配浏览器、Python、Skill、外部引擎和插件包管理。方法实现在各自能力包，按调用时的服务状态取值。

运行 `pnpm --filter @actspace/workspace test` 验证方法清单、路径授权、分块写入和卸载。
