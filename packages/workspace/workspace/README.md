# @actspace/workspace

全局插件 `actspace.workspace` 提供 `workspace.service`。启动时依赖 `actspace.host.workspace` 提供根目录和会话根目录查询，并通过 `actspace.host.methods` 登记工作区、Git 和代码审查方法。会话创建经 `prepare` 解析已登记的工作区，创建失败时撤销本次创建的工作树。没有安装 Git 时，未指定分支的本机普通会话和 Agent 会话仍可使用已登记的本地目录。显式指定分支或请求工作树时仍返回 `git_not_found`，其他 Git 启动错误不会被当成未安装。

- Windows 上仅对本次 Git 命令启用 `core.longpaths`，批量审查按命令行长度分组。部分 Git for Windows 版本仍无法进入过长的工作区根目录。这时未选分支的本地会话可继续使用文件，审查、分支和工作树操作提示缩短路径。普通非仓库目录也不能接受指定分支的请求。
- 工作区登记、发布目录、会话目录统一在使用时校验真实路径。文件、分块、Git、审查和导出都排除服务数据目录及其祖先。数据目录内仅允许默认工作区和归属于会话的工作树。客户端选择目录后调用 `workspaces.register`。在系统中打开文件仍由客户端完成。
- 文本复制按 `HOST_LIMITS.copyTextBytes` 校验整个文件。Markdown 大文件先申请写入，再按偏移传输和核对每块 SHA-256，最后验证目标、长度和整份摘要。取消、超时和断线回收暂存。
- Windows 下工作区登记和 Markdown 直接保存遇到文件短暂占用时，最多额外等待 310 毫秒重新尝试替换。文档重试前复核路径、文件标识、大小和修改时间，目标已变化时保留外部改动并报告保存失败。
- 审查通过独立 Worker 运行 Git，刷新发布 `reviewChanged`。随插件卸载关闭 Worker、撤销登记和订阅。
- `local-services.ts` 在全局上下文一次装配浏览器、Python、Skill、外部引擎和插件包管理。方法实现在各自能力包，按调用时的服务状态取值。业务组合就绪后启用浏览器端口并同步发布的全部工作区。每轮第一次使用浏览器时再确认已保存的连接，监听 `turn/end` 按会话和轮次释放管道，覆盖完成、失败和中断。

运行 `pnpm --filter @actspace/workspace test` 验证方法清单、路径授权、分块写入和卸载。
