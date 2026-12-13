# Harness control

Host 一侧的 Harness 选择与替换：把启动器选定的组合挂成 `main`，之后只有一种替换方式，原地替换。它不执行任务、不构建源码、不评估改动。设计见 `docs/design-docs/自进化的方案设计/` 的 V1-02、V1-03。

## 做什么

- `initialize` 按启动器的选择（`launch`）挂载 `main`：内置 Harness 加上选择里的插件包。某个插件包加载失败时，从错误里找出它，跳过并记一条 `bundle` 回退，其余再挂一次；只剩 `harness.yml` 的覆盖也失败时只挂内置并记 `harness` 回退；内置本身失败就抛错。`pending` 级别的加载失败不逐包跳过，直接抛错，整级退回上一级。
- `applyInPlace(selection, { edit })` 把 `main` 原地换成选择对应的组合：比较前后的条目表，只重启变了的条目，代的 id 不变，版本号加一，追加一条版本日志。失败时换回替换前的条目表（用内存里那份）。拒绝改事件编解码、共享服务和 Host 契约，这些只能重启后生效。
- `users()` 是正在使用 `main` 的数量（租约数）。`onIdle(work, deferred?)` 登记一件空闲后要做的事：使用者数降到 0 时，`HarnessGenerations` 同步通知，这件事在同一时刻排进串行队列，进队列后再检查一次是否空闲；不空闲就继续等，并调用 `deferred`。等待不占串行队列，也不挡新的租约。已经空闲时登记即执行。
- `running()` 是挂载里当前的条目表（只读）。`inspect()` 给出当前版本、版本日志、阻塞原因和各实例的使用情况。`startupReport()` 给出这次启动对自写插件包做了什么。
- `acquire`、`acquireForScope` 取一个租约，由使用 Harness 的一方取、用完释放（一轮对话、子智能体的运行、短读取等）；`close()` 停止接纳，等持有者释放后清理。

## 版本日志

`<dataRoot>/harness/state/selections.jsonl`，由 `SelectionStore` 在独占写租约下追加，写入落盘后才算成功。每行 `{seq, record, checksum}`，`record`（`schemaVersion` 2）只有 `harnessId`、`revision`、`executionDigest`、`source`、`timestamp`。`source` 是 `launch:<级别>:<提交|builtin>` 或 `edit:<修改名>`。读它的有两处：启动时接着编号，统计页显示每个版本的来源。旧格式的文件在第一次启动时转成新格式。

产物仍在 Host 的产物库里。旧模块留在内存里直到应用重启；不承诺卸载代码缓存和自动删除产物。

Cordis 隔离的是注册，不是恶意 JavaScript。只有可信的产物能被加载。这个包没有 Agent 能调用的启用入口，也没有界面。

## 怎么接

Runtime 通过现有生命周期直接使用这个类（`agent-runtime` 创建它并提供 `harness.control`）。标准的 `./plugin` 入口接收 `actspace.host.harness-control` 的选项，只在需要独立装配时使用。

## Host 协议

启停按目标状态执行。设置服务持久化目标、恢复禁用清单与版本后，才调用编辑端口。业务组合就绪时重放未确认的目标，沿用原版本。恢复组合只提供查询。

工作区插件调用本包的 `registerBundleMethods` 登记插件包查询和启停，使用当前服务的插件检查及编辑端口。业务组合不可用时，最小组合通过 `registerRecoveryBundleMethod` 单独登记只读查询。两者都显示恢复停用状态，正常启用成功后清除该标记并提示重启。
