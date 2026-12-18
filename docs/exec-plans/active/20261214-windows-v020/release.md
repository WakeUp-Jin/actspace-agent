# 三端 CI 与 v0.2.0 发布

**批次 2 和 3**　集成、CI 定义、候选版本和打包验证逻辑已提交到同一功能分支。Windows 本机已完成独立源码构建的完整便携 ZIP 与两种 Linux 评测 CLI 验收，包未签名。本机验收后进入 PR 评审阶段，用户已授权推送任务分支并提交 PR。远端三端 CI、四档正式制品、主分支规则与 Release 待验证，详见[执行摘要](../../../exec-runs/20261214-windows-v020/execution-summary.md)。

本批统一维护 `.github/workflows/ci.yml`、`.github/workflows/release.yml`、`scripts/` 中的打包和验证脚本、`apps/desktop/package.json` 的版本、[更新日志](../../../releases/feature-release-notes.md) 和 CI 文档。Windows 首版交付 x64 便携 ZIP，不含安装器和自动更新。

## 1. 让两层测试守住合并

1. **跨平台单测**。复用各包 Vitest 和脚本测试。运行 `pnpm build:deps` 后执行 `pnpm --filter @actspace/tool-pwsh --filter @actspace/sandbox-windows test`。任一系统都能验证三端工具选择、路径、参数、权限域隔离、能力缺失和错误映射。每个已修缺陷保留能重现原失败的断言。
2. **原生集成**。代码 PR 和 main 上保留 Linux 全量检查，三端并行执行 `pnpm build` 和同一组原生回归用例。沿用仓库 CI 的 Node 22 和锁文件。将原生用例集中到 `scripts/test/platform.test.mjs`，以 `node --test scripts/test/platform.test.mjs` 在本机和 CI 复现。数据目录含中文与空格，覆盖 Host 启停、模拟会话写入和重开、文件释放、命令执行、取消和退出。Windows 普通用户验证 PowerShell 7、5.1、仅注册 PowerShell 和沙箱实际能力。其他两端验证原有解释器与隔离行为。预期具备的解释器或后端缺失要报错，不能用全量跳过代替通过。
3. 将矩阵接入 `ci-gate.needs`。代码变更缺跑、失败、取消均使「CI 汇总」失败，纯文档 PR 沿用 `changes` 判定并上报汇总。检查名称稳定后，由有权限的维护者将「CI 汇总」与已有「仓库基础检查」同时设为 main 必需检查。直接检查本功能分支唯一 PR 的合并状态，不另建演示分支。路径过滤的发布工作流仅在相关改动时执行，新增 Windows 插件和发布资源要覆盖在触发条件内。
4. 每次失败保留脱敏日志、系统版本、失败环节和复现命令。若某端失败仍能合并，先修汇总依赖或规则。三端通过前暂停打标签。发布工作流须独立核对待发布 SHA 的 CI 结果，避免手动运行或标签推送绕过 PR 检查。

## 2. 空标签演练四档产物

将桌面版本设为 `0.2.0-rc.1`。macOS 短版本写 `0.2.0`，构建号使用递增数字，应用与清单保留完整版本。在通过 CI 的同一提交上手动运行「发布」，tag 留空。核对 macOS arm64、x64 各一份 DMG 和 tar.gz，Linux x64 一份 tar.gz，Windows x64 一份 ZIP。确认只能从 Actions 下载，没有生成 Release。现有下载保存期为三天，记录工作流链接和产物摘要。

每次打包都复用第二层用例，给同一组测试传入展开后的应用路径。在源码树外用独立数据目录和包内运行时执行 `run --mock --persist --input hello`，再以 `run --mock --resume <session-id> --input again` 恢复同一会话。断言原记录仍在、第二轮只追加一次、重启后能继续读取。尤其核对 Windows 平铺依赖下 Cordis 正常加载。启动实际桌面程序，确认首窗内容可用、Host 就绪、退出无残留。校验包内版本、架构、提交、插件及 SHA-256。仅有文件清单或进程启动信号不足以通过。任一失败都阻止发布。

## 3. 候选版与正式版

- 候选标签 `v0.2.0-rc.1` 与桌面版本精确匹配，指向已通过 CI 的 main 提交。合入后 main push CI 成功且标签尚不存在时，四档验证通过就自动打标签并公开为 Pre-release，不设为 Latest。
- 参照 [DeepSeek Harness 的发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2)，从[已交付的更新日志](../../../releases/README.md)提炼中英文新功能、问题修复、其他变更和完整对比链接。正文末给出系统与架构选择、启动方法、签名状态和已知限制。底部 Assets 附六个下载包、合并清单、SBOM 和 SHA-256 校验文件。明确区分 GitHub 自动附带的源码和可运行应用。
- 候选验证通过后将桌面版本改为 `0.2.0`，重新跑三端 CI，以 `v0.2.0` 重建并复验四档产物。禁止改名复用候选包。正式版合入后按同一流程自动公开为 Latest。修改远端规则仍需授权。本机验证不触发远程发布。
- 公开前核对桌面版本、清单、站点说明及附件，发布后验证下载和校验和。失败时保留诊断，停止发布。已公开的候选有误时升下一候选号。正式版有误时撤下推荐入口，说明影响并发布修订版，保留原标签和历史。回退前用数据副本确认兼容性，避免覆盖用户会话。
