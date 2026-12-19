# 安装与本地开发

安装发布包、从源码运行、命令行和打包的细节都在这里。最短的上手步骤见根目录 [README](../README.md#开始使用)；应用里怎么用，见[官网文档](https://www.actspace.top/docs/)。

## 安装发布包

在 [Releases](https://github.com/WakeUp-Jin/actspace-agent/releases) 选对应系统的包：Windows x64 便携 ZIP、macOS DMG（Apple 芯片和 Intel）、Linux x64 tar.gz。Windows 包未签名，macOS 包是临时签名、未公证，首次打开时系统可能提示。下载后用同一个 Release 里的 `SHA256SUMS` 核对；各系统的启动方法写在 Release 说明里。

打开后在「设置 › 模型」添加一个连接，就可以开始对话。

### Windows 便携版

- **解压。** 把 ZIP 完整解压到可写的新目录，运行 `ActSpace.exe`。
- **更新。** 更新前退出应用并备份主目录和桌面配置，默认分别为 `%USERPROFILE%\.actspace` 和 `%APPDATA%\ActSpace`，项目文件需要另行备份。新版本也解压到新目录，确认会话和设置正常后再处理旧目录。
- **依赖。** 普通对话无需安装 Node.js 或 Git，工作树与提交等功能需要本机 Git。自进化插件试合需要 Git for Windows 2.38 或更高版本。
- **「数据目录正在使用中」。** 等原来的 ActSpace 完全退出后点「重试」。点「退出」只会关掉这次启动的窗口。

## 从源码运行

使用 Node.js 22 和仓库锁定的 pnpm：

```sh
git clone https://github.com/WakeUp-Jin/actspace-agent.git
cd actspace-agent
pnpm install
pnpm dev:log
```

`pnpm dev:log` 会把终端输出同步写入根目录 `logs/`，排障时先看 `logs/latest-dev.log`。不需要日志文件时用 `pnpm dev`。

Windows 下的仓库检查与打包脚本使用 Git for Windows 提供的 Bash，本页的命令可直接在 PowerShell 中执行。

### 停止

直接关闭开发窗口，或在启动终端按 Ctrl+C。Windows 上还可以在同一份源码目录的另一个终端执行 `pnpm dev:stop`，通知运行中的 `pnpm dev` 和 `pnpm dev:log` 退出。请等原终端返回后再启动。已独立运行的便携版和其他项目不受影响。

### 主目录和凭据

- 全部产品数据在主目录，默认是 `~/.actspace/`，可用 `ACTSPACE_HOME` 修改。规则见[目录布局设计](design-docs/core-directory-layout.md)。
- `pnpm dev` 默认用单独的 `~/.actspace-dev/`，第一次从正式主目录复制设置和密钥。
- Desktop 的模型、搜索和图片服务凭据在应用内“设置”页面配置，保存在主目录的 `secrets.json`，请勿分享。Desktop 不读取仓库 `.env` 中的 provider key。

### 自进化评估用的 Harbor

开发版要在「设置 → 自进化」里安装 Harbor，先跑一次 `pnpm evaluation:fetch-uv`，把钉版本的 uv 放到 `dist/evaluation/uv/`。发布包自带 uv，不用这一步。

## 命令行

CLI 通过当前 shell 的显式环境变量读取 provider 配置。先在本机安全地设置 `DEEPSEEK_API_KEY`，再运行：

```sh
pnpm --filter @actspace/agent-cli... build
env LLM_PROVIDER=deepseek node apps/cli/dist/cli.js run --input "hello"
```

无真实 provider 时可使用 CLI `--mock` 验证 Runtime、Session 和输出契约。完整参数以 `node apps/cli/dist/cli.js --help` 为准。

## 检查、构建与打包

常用验证：

```sh
pnpm check:docs
pnpm check:repo
pnpm typecheck
pnpm test
pnpm build
```

打包当前平台的桌面应用：

```sh
pnpm package:desktop
```

打包准备工作和发布流程见[构建与发布](CICD.md)，提 PR 前的检查项见[参与协作](../CONTRIBUTING.md)。
