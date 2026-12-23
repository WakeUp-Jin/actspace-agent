# nono Profiles

这个目录存放 [nono](https://github.com/nolabs-ai/nono) 沙箱的 profile 模板。

本页说明仓库模板写了哪些授权，以及如何核对本机副本。实际访问范围还取决于本机版本、平台、继承的默认配置和启用的组。

## 当前 Profiles

| Profile | 用途 |
|---------|------|
| [codex-night-run.jsonc](codex-night-run.jsonc) | [夜间模式](../PLANS_GUIDE.md)使用的外部沙箱配置示例 |

## 双副本工作流

- **仓库模板**只保存通用设置，不填个人目录、内部地址或密钥。
- **本机副本**放在 `~/.config/nono/profiles/codex-night-run.jsonc`。初次使用时从模板复制。已有配置先比对，避免覆盖本机限制。

按任务收窄 `filesystem.read`，在 `filesystem.deny` 补充需要排除的敏感目录。核对模型连接使用的域名，把所需域名填到 `network.allow_domain`。模板或依赖版本变化后重新核对解析结果、目录读写和网络规则，检查方法见下文。

## 启动夜间模式

只在计划已经过审、授权和停止条件清楚、本机隔离已验证时使用。先核对当前工作树、计划入口、允许写入的路径和联网范围，备份需要保留的数据。命令会关闭 Codex 的逐步审批及内建沙箱，外部限制由 nono 实施。把示例中的 `example` 换成实际计划名，在工作树根目录执行。

```bash
plan=docs/exec-plans/active/example.md
# 目录计划改用 plan=docs/exec-plans/active/example/README.md
test -s "$plan" && nono run --profile codex-night-run --rollback --no-rollback-prompt \
  -- codex exec --dangerously-bypass-approvals-and-sandbox \
  "$(cat "$plan")"
```

示例按名称选本机副本，将计划正文交给非交互命令。回滚参数沿用原有夜间配置，先按本机版本确认快照范围、存放位置和恢复方法。快照无法撤回已经发出的请求。若要观察首轮行为，可先在有人值守的环境按交互模式验证，不要用笼统的提示词代替授权。

## 模板的实际授权

下表只列[模板](codex-night-run.jsonc)显式设置。它还继承 `default`，应以本机解析后的完整策略为准。

| 设置 | 模板内容 | 启动前核对 |
|---|---|---|
| `workdir`、`filesystem.allow` | 工作目录和 `$HOME/.codex` 可写 | 本机配置、会话和状态也在可写范围内 |
| `filesystem.read`、`filesystem.deny` | 扩展读取桌面和下载目录，显式拒绝 `/private/tmp` | 桌面和下载可能包含与任务无关的个人文件，拒绝上级目录也可能挡住工作树 |
| `groups.include` | 删除、凭据、钥匙串、shell 历史及配置保护组，另有 `node_runtime` 和 `git_config` | 核对当前平台的具体成员和生效路径 |
| `environment.deny_vars` | `AWS_*`、`GITHUB_TOKEN`、`GH_TOKEN` | 另查其余变量和文件里的敏感值 |
| `network.allow_domain` | `api.openai.com`、`chatgpt.com` | 域名规则不验证请求正文。可读数据仍可能被发给获准的服务 |

模板没有显式设置单独的 Git、npm 或发布命令策略，也没有逐项列出所有凭据来源。不得据此推断外传、误写或远端操作已被完全阻止。执行者仍须遵守任务范围，越界时停止并记录。

## 旧版使用记录

以下经验来自 macOS 上的 nono 0.72.0 与 codex-cli 0.144.1。其他版本先核对本机帮助和策略输出。不同版本在项目工具中的使用情况见[nono 参考资料](../references/sandbox-research-20261022/README.md)。

- 当时拒绝工作树的父目录会连带拒绝项目，授权整个主目录会与 nono 自身状态目录冲突。只读上下文按目录添加。需要读取本地 skills 时将所需路径加在原有 `filesystem.read` 数组里，避免重复定义同一个键。
- 当时 `system_write_macos` 涉及临时目录，模板显式排除 `/private/tmp`。再选一个独立目录验证普通路径的拒绝效果。旧环境还曾拦截对 SSH 凭据和 CFPreferences 的访问。
- Codex 曾需要写入自身状态库和 sessions。首跑可用不含敏感数据的小任务验证连接。遇到 TLS 或授权错误时，核查代理和信任配置，先确认原因再调整。

## Profile 维护

下列命令沿用上述环境的语法。换成本机实际路径和模型域名，逐条核对输出。

```bash
# 校验格式
nono profile validate ~/.config/nono/profiles/codex-night-run.jsonc

# 工作目录必须是 read+write（在项目目录下执行）
nono why -p codex-night-run --workdir "$PWD" --path "$PWD" --op readwrite

# 模板排除的 /private/tmp 路径预期拒绝
nono why -p codex-night-run --workdir "$PWD" --path /private/tmp/x --op write

# 个人敏感目录必须 DENIED（本机副本）
nono why -p codex-night-run --workdir "$PWD" --path "$HOME/Desktop/<敏感目录>/x" --op read

# 核对允许的域名及清单之外的域名
nono why -p codex-night-run --workdir "$PWD" --host api.openai.com
nono why -p codex-night-run --workdir "$PWD" --host github.com

# 查看完整解析结果
nono profile show codex-night-run
```

## 晨检清单（夜跑次日）

1. 先读 `docs/exec-runs/<plan-slug>/execution-summary.md` 的状态警告和[执行记录](../exec-runs/README.md)，核对实际执行到哪一步。
2. 在工作树外检查可写配置和钩子，再运行 Git 或项目命令。`.git` 可能是指向实际 Git 目录的文件。核对工作树和共享配置、`core.hooksPath` 与生效的钩子目录。本仓库的[安装脚本](../../scripts/install-git-hooks.sh)会设置 `.githooks`，只查 `.git/hooks/` 会漏掉它。
3. 核对 `~/.codex/config.toml` 和其他可写状态的变化。用 `nono audit` 查可用的审计记录。
4. 确认环境可信后，检查工作树、暂存区、未跟踪文件及提交记录。发现意外写入时，先区分原有改动和本次改动，再评估 `nono rollback` 中可用的快照及影响范围。
5. 人看过摘要后，按[计划指南](../PLANS_GUIDE.md)决定继续或收尾。
