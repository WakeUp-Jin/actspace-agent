## [2026-12-26 12:18] | Task: 修复 macOS 本地更新缺少评估命令行包

### 执行环境

- Codex 主智能体，GPT-6，macOS arm64。

### 用户诉求

从源码本地更新时自动准备缺少的评估资源，在构建桌面端前检查，避免构建到一半才发现缺包。

### 变更与原因

- 当前安装的应用也会调用源码里的打包脚本。把检查放在这个入口，已有版本更新时就能使用。
- macOS 默认目录缺任一架构的包时，在临时目录从当前源码生成两份相同的可移植包，退出清理。拒绝本机二进制和声明了运行平台限制的依赖，归档不带 macOS 扩展属性。正式发布仍由 Linux 准备资源。
- 显式指定的资源目录只读。清理旧产物和构建桌面端之前检查两份包非空、摘要相同、归档含启动脚本和 CLI 入口。自动生成时复用本次编译的 CLI 依赖。
- 回归测试用隔离目录和 pnpm 替身跑发布脚本，覆盖缺包、预制包、生成失败、空包、归档损坏和两份内容不同。

### 验证

- 在旧脚本上复现缺包时直接开始桌面构建的问题。修改后 8 个评估资源打包测试通过。
- 在 macOS 无预制包环境下生成的两份归档 SHA-256 一致，解压后通过 CLI 冒烟测试。
- 用本地更新相同的临时签名参数运行 `pnpm package:desktop:dmg`，应用通过签名检查，DMG 通过 `hdiutil verify`。应用内的评估归档与生成的归档摘要一致。
- `npm run ci`、`pnpm lint` 通过。并行验证时桌面转发用例读到了正在清理的编译产物，评估用例超时。产物稳定后单独复跑，转发测试 7 项及该评估用例均通过。

### 未验证与遗留

- 未执行应用内退出、替换和重启，未在 Linux 容器内运行 macOS 生成的包，未在 Windows 实机打包。

### 关键文件

- `scripts/release-package.sh`
- `scripts/package-agent-cli.mjs`
- `scripts/package-evaluation-resources.mjs`
- `scripts/test/package-evaluation-resources.test.mjs`
- `apps/desktop/package.json`
- `docs/CICD.md`
- `packages/harness-evolution/harness-evaluation/README.md`
- `docs/releases/feature-release-notes.md`
