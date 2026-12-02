# P4 用 Harbor 评估（分工计划，Codex xhigh）

设计：[V2-02](../../../design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md) 全文。Harbor：<https://github.com/harbor-framework/harbor>。

旧的 nono 评估已经被 P4d 删掉了。P0 在 `packages/harness-evolution/harness-evaluation/` 建好了新包的骨架，并定义了 `harness.evaluation` 接口和评估结果类型。

## 第一步：先跑通一道题，再写别的

这一步用来验证 V2-02 第 11 节那些没验证过的事。

1. 用 `pnpm package:agent-cli` 打出 Linux 版的命令行包。机器是 macOS，要在 Linux 容器里打，或者用 CI 已有的做法（`.github/workflows/agent-cli-binaries.yml`）。
2. 写 Python 适配器（V2-02 5.3），用 Harbor 跑数据集里的 `hello-world` 这一道题，只跑当前版本，Agent 用 `--sandbox-inherited --permission-mode full-access`。
3. 把下面每一条的结论写进报告：
   - 命令行在没有 nono 的 Linux 容器里，工具能不能真的执行。
   - 候选的产物目录够不够启动，还缺不缺命令行包自己的依赖。
   - 命令行包有没有原生模块，同一个包在容器里能不能用。
   - 桌面端选出的组合，在命令行的 Host 里启动时是不是兼容（`validateCandidate`）。
   - `terminal-bench-sample@2.0` 在线上的登记表里是不是还叫这个名字。
   - 有题目失败时，Harbor 的退出码是多少。

**有任何一条不成立，先停下，用 `hc send` 报告，不要绕过去。** 跑通以后再做下面的事。

## 做什么

1. **适配器**：`packages/harness-evolution/harness-evaluation/` 下的一个 Python 文件，继承 `BaseInstalledAgent`。它只做三件事：安装、运行、报告 token 用量，里面没有判断逻辑。它要跟着应用一起发布。
2. **评估插件（TS）**，实现 P0 的 `harness.evaluation`：
   - 准备两个版本：当前版本的选择文件和产物，候选版本的选择文件和产物。
   - 生成 Harbor 的任务配置：两个 Agent（当前、候选）；数据集来源从 P0 的设置读取函数取；每题次数；本机 Docker 还是 Daytona。
   - 当前版本有基线时只跑候选（V2-02 第 4 节）。
   - 启动 `harbor run`，读结果，按 V2-02 第 7 节对比和判定，写出评估报告。
   - 基线存进 `<dataRoot>/harness/evolution/baselines/`，按"Harness 版本、数据集、模型"区分。候选被批准后，它的结果成为新的基线：提供一个方法给 P2 或 P5 在生效后调用，并写进报告。
   - 任务配置和 Harbor 的结果目录放在 `<dataRoot>/harness/evolution/eval/<修改名字>/`。
   - 出错就重试一次，还错就返回「未评估」，带上原因和日志位置（V2-02 8.1）。
   - 整次最长 2 小时，超时停掉 Harbor，返回「未评估」（8.2）。
   - 改动里有 Host 插件，返回「评估不到」（第 8 节）。
   - `checkEnvironment()` 检查 Docker、Python 3.12 以上、`harbor`，选了云端时还要检查 `DAYTONA_API_KEY`。
3. **模型连接**（V2-02 5.4）：按 P0 定义的模型连接接口实现两份：
   - 桌面端：用 `ModelRuntimeService.resolveMainModel` 和 `getConnectionRuntimeConfig`（`apps/desktop/src/main/model-runtime-service.ts`、`main/settings/facades/providers.ts`）。接口挂在 `apps/desktop/src/main/runtime-v2/model-port.ts` 上。
   - 独立 Host：从环境变量读，照 `packages/host/agent-host/src/node-ports/model-router.ts` 的做法。
   - 评估插件拿到以后，转成容器里的环境变量。
4. **命令行包随应用发布**：
   - 打包版桌面端带上 Linux 版的命令行包（arm64 和 x64）和适配器文件，评估插件能找到它们的位置。
   - 桌面端怎么打包要你自己查（`apps/desktop` 的构建脚本和 `scripts/` 下的打包脚本），改动最小。
   - 开发环境从 `artifacts/agent-cli-managed/` 取。

## 能改

- `packages/harness-evolution/harness-evaluation/` 整个目录
- `apps/desktop/src/main/runtime-v2/model-port.ts`，以及为它新建的文件
- `packages/host/agent-host/src/node-ports/`：新建模型连接的文件；`index.ts` 里加一行导出
- `apps/cli/`：只在第一步发现命令行确实需要改的时候改，改了在报告里说明
- `scripts/package-agent-cli.mjs`，以及桌面端打包相关的脚本和配置

不能改：P0 的契约（要改就报告）、`packages/harness-evolution/plugin-manager`、`harness-repo`（P2 的）、`fixed-renderer-ipc.ts`（P1 的）、`plugin-catalog.ts`（本批归 P1）。

## 不做

- 调用评估的时机和状态变化（P2）。
- 运行设置的界面（P6）。
- 评估 Host 插件、评估主动修改、自建题的内容。

## 验证

```sh
pnpm --filter @actspace/harness-evaluation test
pnpm --filter @actspace/agent-host test
pnpm --filter @actspace/desktop typecheck
```

预期全部通过。单元测试用假的 `harbor` 命令（一个脚本，输出固定的结果目录），覆盖这些情况：
- 通过、持平、变差的判定边界（差值正好是 1/N，和超过 1/N）。
- 有基线时只跑候选。
- 出错重试一次后变成「未评估」。
- 超时。
- 环境缺东西。
- 改动里有 Host 插件。

实跑：在本机 Docker 上用 `terminal-bench-sample@2.0` 跑一次"当前版本对比一个无害的候选"，例如只改了一个工具说明里的一个词。把评估报告和耗时写进报告。
