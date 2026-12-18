## [2026-12-18 17:18] | Task: 合并到 main 后自动发布桌面端

### 🤖 Execution Context

- Codex，GPT-6，本地命令行。

### 📥 User Query

> main 的 push CI 通过后发布尚未打标签的桌面版本。保留四档成品验收，候选版直接公开为预发布，正式版设为 Latest，版本变化时在 PR 预检双语说明。仅本地提交。

### 🛠 Changes Overview

- 自动路径核对本仓库 CI 运行和三端回执，标签已存在则跳过。打包、清单与校验固定使用上游提交。标签推送与手动运行保留原有 CI 核对及有限回退，手动留空标签仅演练。
- 按提交与版本串行，最终任务复查标签和已有发布，在验收完成后公开，异常中断时按运行与尝试编号清理未完成的上传。
- PR 预检复用发布说明生成逻辑。已用临时四档文件验证当前中英文条目、八项校验和及 `v0.1.0...v0.2.0-rc.1` 对比链接，无需调整发布文案。

### 🧠 Design Intent (Why)

默认分支可能在 CI 等待期间前进。固定提交并在写入前再次核对标签，可以避免发布未经本次验证的提交或覆盖同版本发布。

### Unverified & Leftovers（未验证与遗留）

本地用模拟 API 验证门禁、并发复查、公开参数与中断清理。未推送、打标签、创建 Release 或触发 GitHub Actions。远端四档打包、签名、来源证明与公开下载留待首次自动发布验证，已更新技术债跟踪表。

### 📁 Files Modified

- `.github/workflows/ci.yml`、`.github/workflows/release.yml`
- `scripts/desktop-release.mjs`、`scripts/release-package.sh`、`scripts/test/desktop-release-ci.test.rb`、`scripts/test/desktop-release.test.mjs`
- `docs/CICD.md`、`docs/exec-plans/tech-debt-tracker.md`、Windows 候选版发布计划和执行摘要
