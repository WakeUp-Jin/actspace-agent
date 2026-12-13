## [2026-12-13 10:10] | 修复借用 Bash 时脚本识别卡死

### 执行环境

Codex（GPT-6），本地源码与隔离测试。

### 用户诉求

排查借手期间出借服务耗尽内存、桌面无法继续输入的问题。验证长会话和断线收尾。

### 改动与原因

服务提取 Bash 资源和桌面展示命令时共用脚本识别器。未引用的不换行空格能结束一个词，却不属于外层处理的 shell 空白。分词器会在同一位置不停追加空词，导致权限拒绝和界面更新都无法完成。

现在每个词都要消耗输入，否则放弃脚本识别，保留普通命令展示和原有权限判断。按索引判断可保留空引号。补充异常空白、引用和转义用例。两端规模测试比较一千和一万条事件下的字符读取和归档读取，覆盖拒绝与离线结果。

### 未验证与遗留

已用本机双服务、模拟模型和 jsdom 复现。现场没有 JavaScript 调用栈，无法直接确认当时两个进程的最终退出栈。未启动打包桌面或在远端复验。

### 涉及文件

- `packages/util/shared/src/runtime-v2/script-command.ts`
- `packages/util/shared/src/runtime-v2/test/script-command.test.ts`
- `packages/core/runtime/src/test/hand-bash.scale.test.ts`
- `apps/desktop/src/main/test/hand-bash.scale.test.ts`
- `scripts/scale-test-coverage.json`
