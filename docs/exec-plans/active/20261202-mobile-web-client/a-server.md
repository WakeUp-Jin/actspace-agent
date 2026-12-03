# A 服务器端和部署脚本（步骤）

执行者先读 `AGENTS.md`、[计划](README.md) 的「约束」、[规范](../../../design-docs/frontend/front-web-pwa客户端规范.md) 4.1 和 4.3。

## 能改的文件

- `packages/host/agent-host/src/{config,server}.ts`，以及 `packages/host/agent-host/src/test/{config,origin}.test.ts`
- `apps/cli/src/runtime-v2/{seed-home,host-command}.ts`，以及 `apps/cli/src/test/{seed-commands,host-command}.test.ts`
- `scripts/agent-cli/install.sh`、`scripts/test/agent-cli-release.test.mjs`
- 新建 `scripts/dev-deploy.mjs` 和 `scripts/test/dev-deploy.test.mjs`
- 根目录 `package.json`：只加两条脚本
- `apps/web/README.md`、`apps/web/dev-host.config.example.json`
- `docs/SECURITY.md` 第 158 行附近那一段

## 1. `allowedOrigins` 接受 `"*"` 和 http 来源

**`packages/host/agent-host/src/config.ts` 第 42–43 行**

允许的值改成两种：

- 字符串 `"*"`；
- 精确的 `http://` 或 `https://` 来源，即 `new URL(x).origin === x`，协议是 `http:` 或 `https:`。

注意：
- `"*"` 要在 `new URL` 之前单独判断。`new URL("*")` 会抛错。
- 其他值抛 `Origins must be "*" or exact http(s) origins`。

**`packages/host/agent-host/src/server.ts` 第 34–38 行，`isAllowedOrigin`**

第一行加：`if (options.allowedOrigins?.includes("*")) return true;`。其余不变。

**测试**

`src/test/config.test.ts` 新增用例：

- `["*"]` 通过。
- `["http://1.2.3.4:4318"]` 通过。
- `["http://1.2.3.4:4318/"]`（带路径）报新文案。
- `["ftp://x"]` 报新文案。
- `["*.example.com"]` 报新文案。

`src/test/origin.test.ts` 新增用例：

- `allowedOrigins: ["*"]` 时，`isAllowedOrigin("http://evil.example", { allowedOrigins: ["*"], loopback: false })` 为 `true`。
- 用真实 ws 连接：带 `Origin: http://phone.example` 的连接能完成 `host.hello`。

**验证：**

```
pnpm --filter @actspace/agent-host test
```

期望：全部通过。

## 2. 种子默认 `["*"]`

- `apps/cli/src/runtime-v2/seed-home.ts` 第 27 行：`allowedOrigins: []` 改成 `allowedOrigins: ["*"]`。
- `apps/cli/src/test/seed-commands.test.ts` 第 25 行的 `toMatchObject` 加 `allowedOrigins: ["*"]`。
- `apps/cli/src/test/host-command.test.ts`：在用例 "writes the seed configuration…" 里断言写出的 `host.json` 有 `allowedOrigins: ["*"]`。
- `apps/cli/src/runtime-v2/host-command.ts` 第 40 行的提示文案改成：

  `Warning: webRoot is set but allowedOrigins is empty; only http://127.0.0.1 / localhost pages can connect to /rpc. Add the page origin (or "*") to allowedOrigins.`

  逻辑不变。

**验证：**

```
pnpm --filter @actspace/agent-cli test
```

期望：全部通过。

## 3. 安装脚本支持本地包

`scripts/agent-cli/install.sh` 新增环境变量 `ACTSPACE_PACKAGE_DIR`：它是一个目录，里面放着 `release-agent-cli.mjs` 打出的三个 tgz。设置了它时：

- **版本：** 不去 registry 查最新版，从 `agent-cli-<版本>.tgz` 的文件名里取。目录里找不到恰好一个主包时，报错退出。
- **装包：** `npm install` 的包参数换成两个本地路径：先平台子包 `agent-cli-linux-<arch>-<版本>.tgz`，再主包。`--registry` 照旧传，其他依赖还要从 registry 装。
- **其余流程不变：** Node 下载、systemd 服务、配对打印都照旧。
- **升级：** `actspace-agent upgrade` 会原样透传环境变量，所以带同一个环境变量重跑就是升级，不改 `upgrade-command.ts`。

`scripts/test/agent-cli-release.test.mjs` 用现有的 source 模式和 mock 命令加三个用例：

- 设置了 `ACTSPACE_PACKAGE_DIR` 时，版本取自文件名，不调用 registry 的 latest。
- 目录里没有主包时，报错退出。
- 传给 `npm install` 的是平台子包和主包两个本地路径。

**验证：**

```
pnpm test:agent-cli:release
```

期望：全部通过。

## 4. 开发部署脚本 `scripts/dev-deploy.mjs`

用 Node 写，只用 `child_process` 调 `ssh` 和 `scp`。一律用 ssh 别名，脚本里不出现密钥路径。

```
node scripts/dev-deploy.mjs agent <ssh别名> [--skip-build]
node scripts/dev-deploy.mjs web <ssh别名> [--port 4318] [--skip-build]
```

**`agent` 子命令**，依次：

1. 打包：`tmp/mobile-web/locked.sh pnpm release:agent-cli`，带 `--skip-build` 时跳过。代理由调用者的环境变量提供，脚本不写死。
2. 建目录：`ssh <别名> 'rm -rf ~/actspace-dev && mkdir -p ~/actspace-dev'`。
3. 上传：`scp` 把 `dist/agent-cli-release/` 下三个 tgz 和 `scripts/agent-cli/install.sh` 传到 `~/actspace-dev/`。
4. 安装：`ssh <别名> 'ACTSPACE_PACKAGE_DIR=~/actspace-dev sh ~/actspace-dev/install.sh'`，输出原样打印。

**`web` 子命令**，依次：

1. 构建：`tmp/mobile-web/locked.sh pnpm build:web`，带 `--skip-build` 时跳过。
2. 上传：`ssh` 清空并建 `~/actspace-web/`，`scp -r apps/web/dist/.` 传过去。
3. 用户级服务 `actspace-web-dev.service`：
   - 内容是 `ExecStart=/usr/bin/python3 -m http.server <端口> --bind 0.0.0.0 --directory %h/actspace-web`；
   - 用 `systemctl --user daemon-reload && systemctl --user enable --now actspace-web-dev && systemctl --user restart actspace-web-dev` 启动；
   - linger 没开时，打印 `sudo loginctl enable-linger <用户名>` 并退出。
4. 打印访问地址 `http://<ssh 解析到的 HostName>:<端口>/`，HostName 用 `ssh -G <别名>` 取。

**两个子命令共同的要求：**

- 参数不对时打印用法并退出码 2。
- 每个远程命令失败时，打印是哪一步失败并退出非零。

**根 `package.json` 加两条脚本：**

- `"deploy:dev:agent": "node scripts/dev-deploy.mjs agent"`
- `"deploy:dev:web": "node scripts/dev-deploy.mjs web"`

**`scripts/test/dev-deploy.test.mjs`**：把 `ssh` 和 `scp` 换成记录参数的假命令（通过 `PATH` 注入），断言：

- `agent` 子命令调用的命令顺序和参数；
- `web` 子命令的端口传进了服务文件；
- 参数不对时退出码是 2；
- 远程某一步失败时退出非零，并且打印了是哪一步。

这个测试要被 `pnpm test:scripts` 跑到。照 `scripts/test/` 现有测试的接入方式，必要时改 `scripts/run-tests.mjs` 或测试清单。如果要改这两个文件，先报给主会话。

**验证：**

```
node --test scripts/test/dev-deploy.test.mjs
```

期望：全部通过。

## 5. 文档

- **`apps/web/README.md`：**
  - 删掉「页面只和同一个 Host 通信」「默认地址是 `location.origin`」这类说法。
  - 加一节「单独部署网页」：
    - `pnpm build:web`，把 `apps/web/dist/` 放到任意静态服务；
    - 必须用 http 打开（原因见规范 3.1）；
    - CSP 已经写在 `index.html` 里；
    - 开发时用 `pnpm deploy:dev:web EV2`。
  - 加一节「开发部署 Agent」：`pnpm deploy:dev:agent <别名>`。
  - Tailscale 和 `allowedOrigins` 的旧说明改成：种子默认 `"*"`，`host serve` 的配置要给网页来源或 `"*"`。
- **`apps/web/dev-host.config.example.json`：** `allowedOrigins` 改成 `["*"]`。
- **`docs/SECURITY.md` 第 158 行那段：** 改成「`allowedOrigins` 接受 `"*"` 或精确的 http(s) 来源；种子默认 `"*"`，因为凭证不走 cookie，来源检查不是唯一的门，靠配对码和设备凭证」。

**验证：**

```
pnpm check:docs
pnpm lint
```

期望：通过。

## 6. 真机试装（EV2）

在本机设好代理：

```
pnpm deploy:dev:agent EV2
```

期望：
- 输出里有安装成功和连接码；
- `ssh EV2 'cat ~/.actspace/host.json'` 里有 `"allowedOrigins": ["*"]`。

再执行：

```
pnpm deploy:dev:web EV2
```

期望：本机 `curl -s http://43.142.183.224:4318/ | head -c 200` 返回网页的 HTML。

这时网页还是 B、C 改之前的版本，只验证部署通路。

装好后**不配模型**。做完停掉两个服务：

```
ssh EV2 'systemctl --user disable --now actspace-agent actspace-web-dev'
```

EV2 的 linger 已开（2026-12-02）。EV2 是测试机，有免密 sudo，安装需要时可以用 sudo。

## 报告

写到 `tmp/mobile-web/report-A.md`：

- 改了哪些文件；
- 每一步验证命令的结果；
- EV2 试装的输出摘要（不要贴连接码和配对码）；
- 偏离和遗留。
