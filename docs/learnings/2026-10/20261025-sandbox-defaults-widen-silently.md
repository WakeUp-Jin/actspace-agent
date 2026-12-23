# 沙箱后端：Seatbelt 接入、只能授权的模型与默认值悄悄放宽边界

合并自三篇：macOS Seatbelt 接入（2026-07）、只能“授权”的沙箱挖不出只读子目录（2026-10）、沙箱默认值悄悄放宽边界（2026-10）。实现：`packages/sandbox/sandbox-seatbelt/src/backend.ts`、`packages/sandbox/sandbox-nono/`。权限分级语义见 [工具权限分级](../2026-07/tool-permission-tiers-deny-ask-allow.md)。

## 1. Seatbelt 的默认拒绝和路径转义

[当前后端](../../../packages/sandbox/sandbox-seatbelt/src/backend.ts)为一次调用生成权限为 `0600` 的 SBPL 文件，通过 `sandbox-exec -f` 加载，结束时删除。它不能提供域名白名单。旧版以 `-D` 和 `param` 传路径的做法只属于早期实现。

- **`(deny default)` 全拒基线**，而不是 `(allow default)` + 定向拒：危险面（mach 服务、IOKit、sysctl、Unix socket…）列不全。难点是全拒下普通命令连 fork/exec 都跑不了，essential allows 清单要靠成熟项目沉淀——抽取了 sandbox-runtime（Apache-2.0，源自 Chrome 沙盒策略）的清单，这是比代码更值钱的资产。
- 路径由 `sbplString` 统一转义反斜杠与双引号，再写入 `subpath`。包含空格和引号的路径要验证生成内容及实际访问结果。

三个反直觉陷阱：
1. **按 realpath 匹配**：`/tmp`→`/private/tmp`、`/var`→`/private/var`。deny 写 `/var/folders/...` 时内核看到的是 `/private/var/folders/...`，规则不命中——deny 等于没写且不报错（第一版敏感路径禁读测试就这样假绿）。所有注入路径先过 `realpath()`，含看似“肯定不是 symlink”的 home 子目录；`~/.ssh` 是 symlink 时跟 realpath 走。
2. **last-match-wins**：“读广域放行 + 敏感定向拒”必须把 `(deny file-read* …)` 放在 `(allow file-read*)` 之后；输出顺序就是安全边界，用单测锁住（deny 字符串 index > allow）。
3. **嵌套环境下探测**。程序存在也可能执行失败。后端在 macOS 用 `-p` 和允许执行的最小探测配置运行 `/usr/bin/true`，检查错误和退出码。探测成功仅说明具备启动条件。

旧实现还发生过调度器把结构化结果覆盖成字符串的事故。测试要覆盖完整输出链，详见[工具卡片的结果分层](../2026-09/typed-tool-provenance-and-targets.md)。

## 2. 只能“授权”的后端（Landlock/nono）挖不出只读子目录

要求：工作区可写，但 `.git/hooks`、`.git/config` 不可写（否则沙箱命令可植入 hook，等你在沙箱外 `git commit` 时运行）。Seatbelt 一行：`(allow file-write* (subpath "/repo")) (deny file-write* (subpath "/repo/.git/hooks") (literal "/repo/.git/config"))`。Landlock 写不出来：每条规则只能在某目录层级“加”权限，子目录继承，没有“减”。绕法“不授权 `/repo`，逐个授权除 `.git/hooks` 外的子项”会让 `/repo` 根与 `/repo/.git` 根不可写（新建文件需对所在目录有写权限，git 每次要建 `.git/index.lock`），沙箱“安全”了却连 `git status` 都跑不了。

反过来，“全部可读、减去 `~/.ssh`”在只能允许的模型下可做：从 `/` 往下，不含排除路径的目录整体授权、含排除路径的上级展开子项递归、排除路径本身跳过；读取不需要上级目录的写权限，拆分不误伤。**同样“减去一块”，读可用拆分表达，写不行。** macOS 上 nono 的禁读也不用拆分：拆到 `~/Library` 十几个路径会生成上千条授权、启动约 900ms；可选时选模型原生支持的表达方式。

陷阱：nono 清单里的 `deny` 字段在 0.80.0 清单模式下被直接丢弃（源码把 `deny_paths` 写死为空），沙箱内照样能写 `.git/config`；`~/.ssh` 读不到只因没授权。所以安全规则要**反向测试**：验证“禁止的确实被拦”并检查文件真的没写出来（只看返回码可能把“命令自己失败”当“沙箱拦住”）；还要测别名路径（macOS `/System/Volumes/Data/...`）。

Linux 的 nono 后端不支持 `filesystem.write-deny`。早期工具模板将其列为必需能力，导致沙箱不可用。当前普通工具请求用 `guardedWithinWritable` 在运行前记录受保护 Git 路径，退出时检查并尝试恢复，运行期间仍可能发生写入。明确要求禁止写入的请求要另查能力。详见[沙箱设计](../../design-docs/execution-safety/agent-沙箱设计.md)第 5.1 节。

## 3. 旧评估沙箱的默认值

下面是已经退役的评估路径留下的实验。当前评估方式见[评估框架](../../design-docs/自进化的方案设计/评估-V2-框架.md)。

评估沙箱设计：候选只能写临时根，网络只放行模型服务。生成的 nono profile 字面完全符合（`allow` 只有临时根，`allow_domain` 只有模型域名），真实运行却发现：
1. **候选写进了原工作区**：nono profile 默认带“系统写入组”（macOS `system_write_macos` 放行 `/tmp`、`/private/tmp`、`$TMPDIR`、整个 `/private/var/folders`；Linux `system_write_linux` 放行 `/tmp`），测试里原工作区恰好在 `$TMPDIR` 下所以可写。
2. **只放行本机端口时网络全开**：模型服务在 `127.0.0.1`，域名白名单空，只有 `open_port`；nono 把空 `allow_domain` 理解为“不过滤”，不启动代理，所有域名都放行。

这不是 bug，是后端为“多数命令直接能跑”选的默认值；我们 profile 没写的部分也在起作用。配置是“加法”写的、默认是隐式加的——读 JSON 看不出 `/private/var/folders` 可写，要 `nono why --path <路径> --op write` 才看到 `group:system_write_macos`。“空列表”有两种含义（我们：一个都不放行；nono：没配置过滤）。单元测试只能验证写出了什么，验证不了生效后是什么。

做法：边界用**探针**证明——集成测试让候选执行 `probe.mjs`：写原工作区、写 HOME、写别的临时目录、连白名单外域名，每项断言失败（“应该失败”的用例比“应该成功”的重要）；探针位置贴近危险区（这次是因为原工作区放在系统临时目录下才发现）；对“空”显式分支（只有本机端口时写 `block: true` + `open_port`，不把空列表交给后端解释）；按用途收紧，不顺手改别处（评估沙箱排除了系统写入组；工具沙箱也受影响，但改它会让某些工具失败，是另一个决定，交给用户）。

## 自检

1. 敏感路径 deny 为何要对 home 子目录也做 realpath？`existsSync("/usr/bin/sandbox-exec")` 做探测在什么环境出错？
2. allowlist 接口收到空列表，你的代码与底层工具理解一致吗？怎么确认？沙箱配置里没写的部分由谁决定、有无工具打印“最终生效规则”？
3. 只能加一个集成用例，选“该成功的成功”还是“该失败的失败”？除此之外还应测别名路径吗？

来源：`docs/histories/2026-07/20260704-1840-bash-sandbox-e5.md`、[沙箱第一期 history](../../histories/2026-10/20261025-1313-sandbox-v1-tool-sandbox.md)、`docs/histories/2026-10/20261025-1517-sandbox-v2-evaluation-sandbox.md`。
