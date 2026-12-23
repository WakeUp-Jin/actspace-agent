# 用 Profile Context 边界替代 Universal Runtime Facade

## 是什么

当同一个对象同时承载会话、模型、工具、投影与关闭操作时，每增加一项能力，所有宿主都要面对新接口。将进程内的服务装配与对外的应用协议分开，能让各调用方只依赖需要的能力。

## 为什么需要

命令行的一次性任务、桌面应用和 Web 客户端在启动和退出时有不同的需求。先确认谁持有运行时，再决定谁有权调用和释放服务。

## 核心模式

| 场景 | 边界 |
|---|---|
| 命令行单次任务 | `actspace.headless` 组合在进程内运行，runner 调用 `agents.run` |
| 独立服务 | `actspace.host` 组合向服务层提供 `host.application` |
| Desktop / Web | 桌面管理本机独立服务。客户端通过公开协议取得快照和事件，不接收 Cordis Context |

`bootProfileRuntime` 启动对应组合。新增服务的取用、销毁与依赖声明见[运行时插件所有权](20260829-dsh-runtime-plugin-ownership.md)。实际启动路径见[启动与装配](../../design-docs/agent-plugin-runtime/agent-spec-dsh-plugin-assembly-and-agent-startup.md)。

## 常见陷阱

- 只删除类型名、保留同样的万能对象，属于改名而非架构迁移。
- 新增 loader entry 后，必须同时处理 workspace package resolution；隔离 node_modules 下的 Loader 不会自动看到未被依赖声明的包。
- 更改静态组合后，只验证摘要而漏掉入口加载、服务契约和反向释放。旧版文件配置示例不能当成当前启动链。

## 自检问题

1. 一个应用操作是否属于某个产品 Bundle，而不是所有 Host 都需要的 Runtime 核心？
2. shutdown 是否仍由唯一 root owner 执行，并在 Journal flush 后释放？
3. 任何跨进程数据是否已经降级为稳定 Projection/IPC DTO，而不是暴露 Context 或 Fiber？
