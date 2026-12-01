# 平台数据根不是单个 Host 的实现细节

CLI 和 Electron 都需要 Session、artifact、设置与运行时文件。如果 CLI 使用 `~/.actspace`，Electron 使用 `appData/ActSpace`，两边虽然共享同一套 Runtime ABI，却无法发现或恢复对方创建的 Session。这类问题不是路径格式问题，而是跨 Host 数据契约漂移。

## 设计模式

把数据根解析定义为一个公共契约，由 `@actspace/shared` 的 `home-layout.ts` 一处定义，桌面端和命令行都调用它：

```text
显式 data-dir（命令行 --data-dir）
  → ACTSPACE_HOME
  → ~/.actspace（所有平台相同）
```

桌面端把 `ACTSPACE_HOME` 解析出的主目录当作 Runtime 的 `dataRoot`，命令行复用同一个函数，这样 `sessions/<id>/journal.jsonl` 的所有权、writer lease 和恢复语义保持一致。Electron 的 `userData` 另有一个变量 `ACTSPACE_DESKTOP_DATA_DIR`，只放桌面外壳自己的状态，不放会话。主目录和桌面端目录怎么划分、环境变量和各平台默认位置见[目录布局设计](../../design-docs/core-directory-layout.md)。

## 常见陷阱

- 不要把 Electron `appData` 和 CLI 的 home 下隐藏目录分别当作“自然默认值”；它们在同一平台上也可能不一致。
- 改默认位置时不要读旧位置、也不要自动合并或删除旧目录。旧目录可能包含可恢复 Session、凭据或历史配置；需要保留的数据由用户显式复制过去，保证过程可审计、可回滚。旧环境变量不做别名，设置了直接报错并写明新名字，否则旧脚本会悄悄把数据写到意料之外的地方。
- 路径模块不能引用 Node 的模块：它要能被 renderer bundle 安全引用，不然 Vite 会把 `node:os` / `node:path` 带进去。所以用户目录由调用方传入，模块自己只拼字符串。
