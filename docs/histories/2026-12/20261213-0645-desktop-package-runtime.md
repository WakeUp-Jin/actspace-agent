## [2026-12-13 06:45] | Task: 修复桌面生产包主进程依赖

### 🤖 Execution Context

- **Agent ID**　服务边界 V2 B
- **Base Model**　Codex
- **Runtime**　macOS arm64、Node 22、pnpm 10、Electron 45 打包产物

### 📥 User Query

> 排查打包后主进程无法加载工具展示依赖的问题。检查主进程和 preload 的生产引用，增加 CI 回归，隔离打包后静态核验。

### 🛠 Changes Overview

- 逐个检查编译输出。唯一只在开发依赖中声明的运行时引用来自借手预览。将命令预览、工具脱敏和字符截断移到 shared，工具运行时复用同一实现。
- 基础 CI 检查主进程和 preload 的裸模块声明。生产包裁剪后，从每个编译文件核对引用能否在部署目录内解析。补充类型引用、缺包、导出子路径和包外解析测试。

### 🧠 Design Intent (Why)

开发工作区能够解析开发依赖，打包时桌面只部署生产依赖。界面与服务共用脱敏逻辑，主进程无需为展示直接引入工具执行内核。

### Unverified & Leftovers（未验证与遗留）

旧包复现缺少必需依赖。隔离构建的 macOS ad-hoc 包静态解析覆盖主进程和 preload，必需依赖均在包内。未启动应用，启动、服务和窗口交互另行验收。未验证其他平台。

### 📁 Files Modified

- `apps/desktop/src/main/remote-hosts/hand-presentation.ts`、`packages/util/shared/src/runtime-v2/tool-redaction.ts`、`packages/core/tool-runtime/src/redaction.ts`、`packages/core/tool-runtime/src/output-limits.ts`
- `scripts/check-desktop-runtime.mjs`、`scripts/test/desktop-runtime.test.mjs`、`scripts/ci.sh`、`scripts/release-package.sh`、`.github/workflows/base-checks.yml`、`docs/CICD.md`
