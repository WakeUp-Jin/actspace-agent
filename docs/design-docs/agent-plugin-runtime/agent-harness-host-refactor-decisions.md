# Harness 与 Host 重构：最终决定

本文记录 Host 与 Harness 的职责取舍。装配和变更细节见[分层规范](agent-spec-profile-bundle-patch-layering.md)，任务、续跑与租约见[任务生命周期](agent-task-run-lifecycle.md)。

## 目标与优先级

1. 核心与扩展解耦，让 Harness 可以按受控流程演进。
2. Host 与客户端分离，真实承担远端执行、生命周期和连接。
3. 删除重复实现、无用适配和失效测试，让职责与目录容易理解。
4. 当前文档跟代码一致，合并重复内容并退役失效方案；histories 和 learnings 保留。

模块化优先于包数、文件数和行数。默认必装不等于不可替换；Loop 同样属于可替换执行能力。独立模块不强制成为独立 package。不要因精简而合并需要独立演进的职责。

## Host、Harness、Run 与 Session

- Host 是稳定基底，拥有进程、认证连接、接纳和队列、组合选择、存储及资源管理。自进化面向 Harness，Host 升级不混入此功能。
- Harness 是 Host 上独立装配的插件组合，包含 Loop、工具、上下文和策略。每个 Run 独立持有一个代次的租约，同一代次内可以原地更新工具。Session 跨 Run 保留。
- Desktop 主进程启动本机独立 Host，经协议发送请求。退出本机应用不承诺本机任务后台继续。断开远端客户端不会取消远端服务已接纳的任务。
- 主 Run 获取当前组合的租约。子 Run 沿父作用域获取同一代的独立租约，继承权限上限与取消约束。原地更新可在后续 Step 生效，运行中的 Loop 不切换。
- “版本”表示可识别的实现/配置组合，不是产品 v1/v2，也不是模型版本。编辑磁盘源码不等于启用。

当前源码分工见[总体架构](agent-target-overall-architecture.md)、[Runtime](agent-target-runtime-architecture.md)、[Task/Run](agent-task-run-lifecycle.md)。

## Profile / Bundle / Patch 与启用

- Profile 提供启动身份，Bundle 组织组合，Patch 表达相对明确基线的差异；基线冲突拒绝，不自动合并。
- Patch 生成完整新定义。启动时整体装配，运行中原地更新只替换变更条目，内核等插件等到没有租约时才替换。
- 固定运行产物包括实现依赖与资源，不能只固定入口文件；不冻结工具操作的工作区。旧 Run 所用产物不被后续编辑覆盖。
- HarnessControl 负责挂载 `main`、原地替换、等空闲后替换和版本日志；generation/lease 机制只管理实例生命期和空闲判断。启用来自用户对一次修改的审批，代码修改、Bash 或文件授权不包含它。
- 静态契约与隔离装配都要检查；通过不等于行为效果提升。修改不能批准自己，也不能靠真实业务副作用证明可用。
- 替换失败换回替换前的条目表；清理失败单独诊断，不逆转已完成的替换。普通任务失败不自动回退，回退同样走审批。
- 共享 Host 能力、codec 或持久格式变化需要重启和兼容检查。启动时可能回退候选或跳过有问题的插件包。按 Harness 检查实际装配报告和阻断原因，见[分层规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。
- 最近成功选择持久化（已批准的提交和版本日志）；固定文件保留供回退，不新增自动 GC，也不承诺卸载 Node ESM 内存。

详见[组合契约](agent-spec-profile-bundle-patch-layering.md)和[Host 指南](agent-host-guide.md)。

## 任务、队列、配置与审批

- 队列保存内容，也可记录接纳时的模型选择和权限等配置。Harness 在执行时取租约，模型选择与权限合并见[任务生命周期](agent-task-run-lifecycle.md)。
- 模式在同会话的 Run 之间可换，单次 Run 固定模式，不做运行中模式切换。
- 插入是把队列中的内容指定给当前 Run，不建第二套队列。主任务服务统一决定接纳、顺序、取消与消费。
- 接纳以持久保存成功为界；同一次提交稳定标识去重。丢回执重试返回原任务，不保证外部工具副作用 exactly-once。
- 审批等待不消耗执行时长预算，显式截止时间仍生效；离线不自动批准，取消使待审批失效，不撤销已发生的外部副作用。
- 多端可同时操作，Host 排序、校验 revision；审批 first valid wins，不做控制权移交。

## 客户端、认证与会话归属

- 进程内类型化直调；Desktop renderer/main 保留 IPC。进程外 JSON-RPC over WebSocket，Desktop 支持 WSS 和 SSH 隧道；SSH 不另造业务协议。
- 单所有者、多设备、自管 Host；不增加多租户系统。一次性短期配对码授予独立设备凭据，后续自动连接，设备可单独撤销。
- SSH 使用系统配置、密钥和 agent，校验服务器身份；回环访问不是授权，关闭隧道不停止 Host。
- 会话创建前选 Host，创建后固定归属；统一展示本地/远端会话，以标签区分，不按 Host 切整页列表。已有会话不隐式迁移。
- 服务器拥有工作区、Provider、密钥和模型配置。客户端选择 Host 公布的能力，不同步本机凭据或误用本机路径。
- 断线保留历史、输出和可编辑草稿，禁发/停止/审批；新离线草稿不自动发送。未确认提交以原标识核对。
- 重连恢复当前状态与保留输出，再衔接订阅；历史分页，不永久逐字重放流式输出，不重新执行任务。
- 发送时上传附件，全部成功再提交；失败保留正文/附件。结果经认证访问或主动保存，不自动覆盖本机文件，不做目录同步。

## 维护与恢复

正常维护拒绝新任务、暂停领取队列，等待 Run 和审批收尾。强停请求取消并限时清理。重启时按任务账本判断能否续跑，不重放结果未知的工具调用。客户端断线不触发服务恢复。

## Cordis 与资源所有权

- 统一使用 Cordis 插件、Service、事件与生命周期，不另造事件总线。通知默认 emit，监听注册处隔离异常，异步工作由监听插件拥有。
- 必需持久化、权限、审批和工具结果属于能力调用链，不能靠 fire-and-forget 通知完成。checkpoint 必须 await 服务。
- 扩展使用 Cordis 约定的 emit/waterfall/parallel/serial/bail，事件声明记录 @mode；不按名称猜测分发方式。
- Context 释放只回收正确登记的资源，不自动撤回已发生的文件或业务副作用；Cordis 同进程插件不是恶意代码沙箱。
- 共同应用操作、调度、Run 绑定与入口策略按职责区分。标题是可选 Desktop 行为，辅助文本调用保留现有用途；此次清理移除基类标题钩子，使用 Cordis 观察与独立资源所有者。

### Cordis 采用决定

ActSpace 采用 DSH 发布的 `@deepseek-ai/cordis` 族作为插件生命周期与事件基底；实际版本以依赖声明和 lockfile 为准，不在文档里重复维护版本表。

- 选择理由：Service 注入、依赖驱动激活、Effect 所有权和可等待释放，使替换 Harness 后能停止旧树拥有的监听器、定时器、连接及其他注册资源。通知直接用 Cordis `emit`；需返回值或持久化屏障的业务操作用约定的干预模式或显式 await 服务接口，不新增独立 EventHub。
- 释放资源不能撤回已写入文件、已发出请求或已发送消息的外部影响；补偿、权限、审计和将来的自进化流程仍需领域设计。Cordis Context/Scope 不提供不可信代码的安全隔离。
- 采用约束：精确固定同一发布族，拒绝上游命名空间混装、私有 deep import、修改 `node_modules` 和生产 HMR；用户配置保持 JSON-safe，凭据只传引用。Loader pending 不是启动成功，required 服务和 capability 必须通过装配检查。
- Cordis 可能并行释放同树 Effect，不能依赖注册逆序保证跨服务 durability。Host 退出显式先 drain Run，再关闭 Session，最后释放树；插件自己的 Effect 保留局部和失败路径的资源释放责任。
- Node/Electron、fresh install、packaged runtime、单实例、异步释放和真实外部能力属于不同验收门禁，见[测试策略](agent-testing.md)；一次源码检查不能冒充全部发行门禁通过。
- 只有上游停更缺陷、供应链不可用或公共 API 无法实现必需语义等证据，才重新评审 fork，且需同时明确维护、漏洞响应和退出路径。
- Host 基底保持稳定；Harness 修改经验证后原地替换，只重启变了的条目；租约数为 0 才替换内核等插件，不实现运行中换 Loop。

## 适用范围

自进化工具、评估和审批见[自进化设计](../自进化的方案设计/README.md)。手机和浏览器行为见[Web / PWA 规范](../frontend/front-web-pwa客户端规范.md)。底座的受控进程测试无法证明云部署、外部付费模型或手机交互已经通过验收。

## 早期决定保留的理由

采用 DSH 发布的 Cordis 基底而不引入其完整产品；Agent 语义、Session 格式和 Host 流程归 ActSpace。Provider wire/catalog 留在 LLM Adapter，凭据和代理留在 Host；固定前端不执行任意插件代码。

Profile-first 表示先确定组合身份和资源所有者，不表示全应用只有一棵执行树。Headless 与独立 Host 复用应用服务，保留各自输入和退出策略；managed ESM 支持插件装配，CLI 默认临时会话、显式持久化。早期全量 restart-only、用户 Inbox、仅允许 JSONL 的限制已由本页决定替代。
