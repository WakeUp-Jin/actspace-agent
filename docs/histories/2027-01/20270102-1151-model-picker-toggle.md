## [2027-01-02 11:51] | 在可用模型列表中勾选和移除模型

### 🤖 Execution Context

- **Agent ID** `模型与连接设置`
- **Base Model** `GPT-6.3 Astra`
- **Runtime** `ActSpace`

### 📥 User Query

> 设置中的「获取可用模型」只能添加模型，希望也能取消勾选来移除模型，之后可以重新勾选。

### 🛠 Changes Overview

- 弹窗从当前连接读取已添加项，允许对所有候选切换勾选。搜索后的批量勾选只作用于可见行。保存前显示已选数量、增删数量与受影响的用途。
- 只提交实际改动。先批量添加，再按当前连接里的模型键逐个移除。中途出错时停止并在弹窗显示原因，重试跳过已经保存的项。行内移除仍可撤销时，重新选中并保存会取消定时移除。
- 先用旧实现复现已添加行点击后仍禁用、计数漏掉已有模型、筛选结果不能取消全选。补充复原、取消、纯移除、混合增删、重开、保留列表外模型和自定义配置、失败重试测试。

- 独立验收在真实 Electron 中发现，部分失败后重试会重复提交前面已成功的操作。设置通知在写入响应之前到达，触发的回读让写入响应失效，下一次写入又让回读失效。现在按最后已应用的视图序号接收写入结果，继续丢弃过期回读。后台读取成功或失败都不会清掉保存错误。
- 增加通知早于响应、延迟回读、回读失败、部分保存后重试或取消再重开的回归测试。隔离 Electron 中分别测试混合增删、纯移除及先添加失败再移除失败，核对实际调用记录，重试只再次移除了失败的那一项。

### 🧠 Design Intent (Why)

原弹窗把已添加的行固定为勾选并禁用，提交入口只处理添加。现在探测结果决定候选范围，当前连接决定已安装状态。按差异保存可避免重建保留项，也不会误删本次探测没返回的模型。移除沿用服务端既有用途回落规则。

### Unverified & Leftovers（未验证与遗留）

- 已在浏览器 mock 和隔离 Electron 中验证交互、浅深主题和窄窗。Electron 使用本地模拟的模型列表服务，实测了 IPC 写入和重启回读。未访问用户的真实模型服务，未在 Linux 上执行截图基线比对。
- 多项保存使用已有接口，完成的步骤会持久化，失败时不会整体回滚。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/settings/models/FetchModelsDialog.tsx`
- `apps/desktop/src/renderer/components/settings/models/ConnectionDetailPage.tsx`
- `apps/desktop/src/renderer/components/settings/models/use-model-connections.ts`
- `apps/desktop/src/renderer/test/model-settings.test.tsx`
- `apps/desktop/src/renderer/test/model-picker-retry.test.tsx`
- `packages/util/shared/src/model-connections.ts`（仅注释）
- `docs/design-docs/frontend/front-设置页规范.md`
- `docs/design-docs/frontend/front-组件与交互模式规范.md`
