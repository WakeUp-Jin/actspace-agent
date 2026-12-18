# @actspace/append-store

`AppendOnlyJsonl<T>`：只追加的 JSONL 日志，从 `harness-control` 的 `SelectionStore` 抽出，供名册、Space、看板、订阅等需要「先落盘、再确认」的存储共用。

## 行格式与保证

- 每行 `{seq, record, checksum}`：`seq` 从 1 连续递增，`checksum` 是 `{seq, record}` 的 sha256。
- `append` 写入一行后对文件执行 fsync，并在 macOS 和 Linux 上同步目录（Windows 不支持目录 fsync），返回后才算确认。
- 打开时逐行校验顺序号和校验和，校验失败直接拒绝并保持失败状态；末尾不完整的半行先存进 `recovery/partial-<uuid>.jsonl` 当证据，再截掉。
- 可选 `migrate`：旧行转换成新行后，用临时文件加 rename 原子重写整份日志。
- 内存里的当前状态不在这个库里：调用方在 `open(onRecord)` 和 `append(record, onAppended)` 的回调里自己折叠。`validate(record, seq)` 在重放和追加前调用，抛错就拒绝这一行。
- 写失败或租约丢失后，库进入「粘住」的失败状态，之后每次调用都重新抛出这个错误；用 `createError` 换成调用方自己的错误类型。

## 并发与租约

- 租约（`acquireLease`）是**可选注入**：不注入时，由调用方保证同一个文件在同一时刻只有一个进程内服务在写。
- **同一个文件只允许一个进程内服务写**，写入在服务里排队（内部一条串行队列，按调用顺序落盘）；这个库不做跨进程文件锁。需要跨进程互斥的存储（例如 Harness 选择记录）注入会话写入租约。
- 一个实例对应一个文件；同一个目录里放多个日志，用不同的 `fileName`，各开一个实例。

## 依赖

只依赖 `@actspace/composition`（`canonical`，保证校验和与键顺序无关）。不依赖任何插件包，没有模块级状态。
