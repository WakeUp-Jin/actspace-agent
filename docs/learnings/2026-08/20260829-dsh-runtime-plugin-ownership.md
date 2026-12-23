# DSH Runtime 的插件所有权迁移模式

## 是什么

Bootstrap 负责选择组合、接入 Host 能力和管理启动。插件在各自的生命周期里登记服务与工具。两者的边界由[启动与装配规范](../../design-docs/agent-plugin-runtime/agent-spec-dsh-plugin-assembly-and-agent-startup.md)维护。

## 为什么需要

如果启动函数先建出所有对象，再让插件被动领取，真实依赖就藏在启动函数里。把服务创建移到声明它的插件中，启动失败、卸载和替换才有共同的检查入口。

## 核心模式

1. 启动入口选择 `actspace.headless` 或 `actspace.host`，由 `bootProfileRuntime` 创建对应组合。Desktop 管理独立 Host，客户端通过协议调用它。
2. 按 [Cordis 适配器](../../../packages/composition/cordis-adapter/README.md) 的服务键和声明取用依赖。可选服务用 `getService`，必需服务用 `requireService`，租约上用 `getLeasedService`，注册用 `provideService`。
3. 长生命周期资源通过插件清理或明确的关闭入口释放。测试要覆盖初始化中途失败和反复装卸。
4. Headless runner 使用 `agents.run` 提交工作，调度细节见[Task 与 Run 生命周期](../../design-docs/agent-plugin-runtime/agent-task-run-lifecycle.md)。早期的 `agent.followup` 示例已退役。

操作入口为什么不做成一个跨宿主的万能对象，见[Profile 与进程边界](profile-context-boundary-replaces-universal-runtime-facade.md)。

## 常见陷阱

1. 添加依赖时同步检查 workspace 依赖关系、包导出和构建产物。旧工作树里残留的链接可能掩盖缺失声明。
2. 让唯一提供方负责同一个作用域内的服务注册，检查 manifest 的注入与提供声明。
3. Host fallback 与 plugin-owned service 同时存在时，RuntimeHandle 可能悄悄使用旧对象；默认路径应验证 required service 并优先 Context lookup。
4. Session metadata/title 事件仍需使用核心 owner，不能因为事件由 headless runner 触发就改 owner。

## 自检问题

- 没有对应 Host 能力时，插件能否说明自己缺少哪项依赖？
- 必需服务尚未就绪时，调用入口能否阻止半初始化状态被使用？
- Headless 调用方能否只依赖任务接口，不接触具体的 Loop 类？
