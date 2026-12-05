# 包 0：环境与隔离目录

## 前提

- 读 `tmp/acceptance/research/r7-dev-harness.md`（§1 启动、§2 种连接、§4 两段启动）和 `r2-roster-evolution.md` 的「B1」小节。
- 基线（typecheck、`pnpm test`、`./scripts/ci.sh`）主会话已跑，结果读 `tmp/acceptance/reports/00-baseline.log`，本包不重跑。
- 全程不打印、不记录任何密钥值；不改源码，不提交。以下 `REPO` 为仓库根，`ACC=$REPO/tmp/acceptance`。

## 步骤

| 编号 | 操作 | 预期 | 证据（截图/磁盘文件/日志） | 已知遗留 |
|---|---|---|---|---|
| S0 | 报告首部记 `git rev-parse HEAD`、`git status --short`；`lsof -nP -iTCP:5173,9229,9230 -sTCP:LISTEN` | 三个端口空闲。5173 被占时只记 pid，不杀不认识的进程；改用 `VITE_DEV_PORT=5174` 并同步下面脚本里的页面 URL | 命令输出 | r7 调研时 5173 有 pid 51910 在听 |
| S1 | `mkdir -p $ACC/home $ACC/desktop-data $ACC/workspace $ACC/shots $ACC/pw`；`chmod 700 $ACC/home`；`ACTSPACE_HOME=$ACC/home`，`ACTSPACE_DESKTOP_DATA_DIR=$ACC/desktop-data`，`ACTSPACE_WORKSPACE_ROOT=$ACC/workspace` | 三个目录存在 | `ls -ld` | 旧变量 `ACTSPACE_DATA_DIR` 会直接报错，别用 |
| S2 | 写并运行 `$ACC/seed-deepseek.mjs`（见下），先 `ACTSPACE_HOME=$ACC/home node $ACC/seed-deepseek.mjs` | 只输出 `ok` 加条数；`$ACC/home/secrets.json` 权限 0600，顶层只有 version/providerCredentials/deepseek | `ls -l`、`jq 'keys' $ACC/home/secrets.json`（只看键名） | 残缺 settings 能否被补全 r7 未验证，见 S6 |
| S3 | 预置「我的 Agent」迁移条件：`mkdir -p $ACC/home/harness/repo && cd` 其中，`git init -b main`；`cp -R ~/.actspace-dev/harness/repo/bundles/date-diff bundles/`（先 `mkdir bundles`，只读源目录）；写 `harness.yml` 为 `bundles:\n  - date-diff\noverrides: []\n`；`git add -A && git -c user.name=acc -c user.email=acc@local commit -m seed` | `git show main:harness.yml` 含 date-diff，非初始内容 | git log、文件内容 | 空配置会让迁移标记写成 `none`，B1 就判「前提不成立」 |
| S4 | 写非空 `$ACC/home/AGENTS.md`（几行中文说明即可，如「验收用主目录规则：回答简短。」） | 文件非空（D2 的前提，见 r4 §0） | `wc -c` | |
| S5 | 两段启动。(a) 构建一次：`pnpm --filter @actspace/desktop run build:deps:dev && node scripts/package-browser-components.mjs && pnpm --filter @actspace/desktop run build:electron`，再后台跑 `pnpm --filter @actspace/desktop dev:renderer`（日志 `$ACC/vite.log`）。(b) 另起 Electron：`unset https_proxy http_proxy all_proxy`（只在这条命令的环境里），带上 S1 的三个变量 + `ACTSPACE_INSPECT_MAIN=9229`，`cd apps/desktop && pnpm run dev:electron:run`，输出到 `$ACC/electron.log`。pnpm 安装等联网命令照常带 7897 代理（见 r7 §7） | 日志有 `[dev-runtime] home … desktop data …` 且是 `$ACC` 下目录，否则立刻停止；`curl -s 127.0.0.1:9230/json/list` 有 5173 的 page | 日志片段、curl 输出 | 重启 = 对 Electron 发 SIGTERM，轮询 9229/9230 释放（上限 60 秒），再按 (b) 重起；vite 不动 |
| S6 | 把 CDP 助手拷到 `$ACC/pw/drive.cjs`：以 `tmp/codex-acceptance/20261130-directory-layout/drive.cjs` 为底，`require` 路径换成 `$REPO/tmp/deepseek-harness/node_modules/.pnpm/playwright-core@1.61.1/node_modules/playwright-core`（r7 §3 的原路径在临时区，可能已被清）。用法 `node $ACC/pw/drive.cjs '<异步代码>'`，变量 `page browser out fs` | 能截图一张 `$ACC/shots/00/home.png` | 截图 | 原脚本连 9230、过滤 5173 页 |
| S7 | 启动后核对：左栏「Agent 名册」里有「我的 Agent」；`$ACC/home/harness/agent-migration.json` 的 status；设置 › 模型 有 DeepSeek 且已装 `deepseek-flash`、任务绑定非空；`general.defaultPermissionMode` 记录现值，A7/C5 要「默认」需审批的模式，必要时在设置里改并记录 | 迁移 status=done；模型可用，发一句「你好」能流式回复 | 截图、marker 内容 | 开发 settings 现值为 `auto-review` |
| S8 | 退路：S2 的 settings 被拒或模型页是空的 → 删掉 `$ACC/home/settings.json`，在 UI 设置 › 模型 添加 DeepSeek。密钥用 node 脚本读 `~/.actspace-dev/secrets.json` 的 `deepseek`，经 CDP `page.fill` 直接填进输入框，不经剪贴板，不打印 | 连接建好，能对话 | 截图 | 写明用了退路 |
| S9 | 收尾（全部包做完，或本包被要求关机时）：对 `node scripts/desktop-dev.mjs` 或 Electron 与 vite 自己启动的进程发 SIGTERM，`pgrep -fl ActspaceDev` 无残留；再 `lsof` 确认端口释放 | 端口空闲 | 命令输出 | 只杀自己启动的 |

### seed-deepseek.mjs（≤15 行，逐字写入）

```js
import fs from "node:fs"; import os from "node:os";
const src = os.homedir() + "/.actspace-dev/", dst = process.env.ACTSPACE_HOME + "/";
const sec = JSON.parse(fs.readFileSync(src + "secrets.json", "utf8"));
const st = JSON.parse(fs.readFileSync(src + "settings.json", "utf8"));
if (!sec.deepseek) throw new Error("没有 deepseek 密钥");
const ds = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => k.startsWith("deepseek:")));
const m = st.models ?? {};
fs.writeFileSync(dst + "secrets.json", JSON.stringify({ version: 2, providerCredentials: {}, deepseek: sec.deepseek }), { mode: 0o600 });
fs.writeFileSync(dst + "settings.json", JSON.stringify({ version: st.version, models: { layersVersion: m.layersVersion, connections: ds(m.connections), definitions: {}, overrides: ds(m.overrides), installed: ds(m.installed), taskBindings: m.taskBindings } }, null, 2));
console.log("ok", Object.keys(ds(m.connections)).length, Object.keys(ds(m.installed)).length);
```

## 报告要求

写 `tmp/acceptance/reports/00-setup.md`：每项 S0–S9 记通过/失败/已知/未覆盖；失败写复现步骤、证据、怀疑的代码位置；单独一节「UI 待用户审」；记下最终用的启动命令（不含密钥），供后续包照抄。不改源码，不提交。
