# 可恢复隐藏必须是持久状态，而不是列表过滤

## 是什么

当列表数据会从数据库、历史记录或磁盘扫描结果反向补全时，“从侧边栏移除”不能只写成前端 `filter`，也不能直接删除注册项。更稳妥的模型是在注册项上保存 `hidden` 一类持久可见性状态，让数据存在性和导航可见性保持独立。

## 为什么需要

许多桌面应用会在启动或刷新时执行 reconciliation：读取当前 registry，再从 session、最近目录或扫描结果中补回缺失条目。如果隐藏只存在于组件状态，重启后会丢失；如果删除 registry 条目，只要历史 session 仍指向该路径，下一次 reconciliation 又会把它补回来。

因此需要区分两个问题：

- 资源是否存在：Workspace、session 和本地文件仍然保留。
- 资源是否出现在导航中：由 `hidden` 决定，并跨重启保存。

## 推荐模型

```ts
type RegistryEntry = {
  id: string;
  path: string;
  hidden?: boolean;
};

function mergeDiscoveredPath(registry: RegistryEntry[], path: string) {
  const existing = registry.find((item) => item.path === path);
  if (existing) return registry; // 保留 existing.hidden
  return [...registry, { id: createId(), path }];
}
```

恢复操作也应是显式状态转换。例如用户重新选择同一绝对路径时，将 `hidden` 清为 `false`，而不是创建第二个相同路径的条目。

## 扫描也可能回写

启动扫描读到旧状态，用户随后隐藏工作区，扫描再把早先的快照写回，就会把工作区重新显示出来。所有可能修复、补全条目的读取都应和显式修改共用一条事务队列。唯一临时文件、并发控制、Windows 改名重试与跨进程限制统一见[原子写与串行化](atomic-json-registry-write-transactions.md)。

## 另一个必要不变量：当前选择始终可见

隐藏或批量归档可能影响当前正在显示的 session。执行破坏导航落点的操作前，应先选择新的可见落点：

1. 对目标集合做快照，避免切换后把新 session 误算进批处理。
2. 优先切换到目标集合之外、且不属于隐藏 Workspace 的现有 session。
3. 没有合适会话则回到新建会话草稿，等到首次发送时才创建会话，见[左侧会话栏](../../design-docs/frontend/front-左侧会话栏规范.md)和[工作树准备](git-worktree-preparation-transaction.md)。
4. 落点建立成功后，再隐藏或归档原目标。

这个顺序避免出现“侧边栏已经移除，但主内容区仍指向不可到达对象”的幽灵状态。

## 常见陷阱

- reconciliation 发现已有路径时覆盖整条记录，意外把 `hidden` 重置。
- 隐藏 Workspace 后只过滤普通分组，却忘记过滤 Pinned 等第二个入口。
- 批量操作先切换/新建，再重新查询目标集合，把新落点也一起归档。
- fallback 只排除目标集合，没有排除此前已隐藏的 Workspace。
- 把“隐藏”实现成删除，导致恢复能力和历史关联一起丢失。
- 读后补全和显式修改分别排队，导致旧快照覆盖较新的隐藏状态。

## 自检问题

1. 应用重启并重新扫描历史 session 后，隐藏条目是否仍保持隐藏？
2. 同一资源是否可能从普通列表、Pinned、搜索结果等多个入口泄漏出来？
3. 隐藏当前资源前，新的当前选择是否已经建立且可见？
4. 所有可能回写 registry 的读取和更新，是否共享同一个串行化边界？

来源：`docs/histories/2026-07/20260729-1339-workspace-sidebar-actions.md`
