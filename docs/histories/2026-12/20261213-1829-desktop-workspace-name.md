## [2026-12-13 18:29] | 修正桌面端首次启动的默认工作目录名

### 执行背景

根据提交 `e6e564b4` 补记。原提交标注 Claude Opus 5.5 协作。

### 用户诉求

桌面端自动创建的工作目录名开头应只有一个点。

### 改动与原因

数据目录名本身可能以点开头。桌面服务首次初始化时先去掉前导点，再生成同级工作目录名，例如 `.actspace-dev-workspace`。已有配置和命令行手动初始化的工作目录保持原样。

### 验证与遗留

提交增加了正式、开发和自定义目录名的路径测试。本次根据提交补记，未复跑当时版本或验证全新安装。

### 关键文件

- `apps/cli/src/runtime-v2/host-command.ts`
- `apps/cli/src/runtime-v2/seed-home.ts`
- `apps/cli/src/test/seed-commands.test.ts`
