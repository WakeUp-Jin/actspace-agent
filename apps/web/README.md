# @actspace/web

ActSpace 的浏览器 / PWA 客户端：手机和电脑浏览器通过 WebSocket 连接多台 ActSpace Host（`@actspace/agent-host`），查看会话、实时看回复、审批工具调用、发送消息。设计规范见 [front-web-pwa客户端规范](../../docs/design-docs/frontend/front-web-pwa客户端规范.md)。

- 窄屏（< 1024px）单栏，宽屏两栏；不含 desktop 独有功能（终端、Git 审阅、浏览器）。
- 每台服务器独立配对、连接和恢复；连接码或手填地址指定 Host，WebSocket 走 `/rpc`。
- 凭据（配对后得到的 token）保存在本浏览器的 `localStorage`，在服务器上执行 `host revoke` 即可失效。

## 前置：构建依赖

```sh
pnpm install
pnpm --filter "@actspace/client..." build     # web 通过 package exports 使用 @actspace/client 的 dist
pnpm --filter @actspace/agent-cli build        # 得到 apps/cli/dist/cli.js（actspace-agent）
```

## 准备 Host 配置

```sh
cd apps/web
cp dev-host.config.example.json dev-host.config.json   # 已在 .gitignore
mkdir -p .dev-workspace                                 # 示例工作区；可改成任意已有目录的绝对路径
```

配置里的相对路径都相对配置文件本身。`providers[].keyEnv` 指定的环境变量**必须存在**（mock 模式下也会检查），真实 key 只通过环境变量提供，不写进文件。

## 流程一：开发（Vite 热更新）

```sh
# 终端 1：Host（--mock 不调用真实模型，回复是固定的演示文本）
export DEEPSEEK_API_KEY=sk-test-mock  # --mock 下任意非空值即可
node ../cli/dist/cli.js host serve --mock --config dev-host.config.json

# 终端 2：页面，http://127.0.0.1:5174（desktop 占用 5173）
pnpm dev:web            # 在仓库根目录执行；/rpc 由 Vite 代理到 ACTSPACE_HOST_URL（默认 http://127.0.0.1:4317）

# 终端 3：生成一次性配对码，填进页面
node ../cli/dist/cli.js host pair --config dev-host.config.json
```

回环 http 来源（`http://127.0.0.1:*`、`http://localhost:*`）只在 Host 不启用 TLS 时放行，所以开发时 `allowedOrigins` 可以为空。

## 流程二：同源预览（Host 托管 dist）

```sh
pnpm --filter @actspace/web build                       # 产出 apps/web/dist，配置里 webRoot 指向它
node ../cli/dist/cli.js host serve --config dev-host.config.json
# 浏览器打开 http://127.0.0.1:4317 ，再用 host pair 生成配对码
```

## 用真实模型

去掉 `--mock`，把 `DEEPSEEK_API_KEY` 换成真实 key：

```sh
export DEEPSEEK_API_KEY=sk-...
node ../cli/dist/cli.js host serve --config dev-host.config.json
```

用其他服务商时修改 `providers`：`type` 可选 `openai-completions`、`openai-responses`、`anthropic-messages`；`baseUrl` 必须是 https（或回环 http）；`defaultModel` 写成 `<provider id>/<model>`。

## 单独部署网页

```sh
pnpm build:web
# 把 apps/web/dist/ 放到任意静态服务
# 开发部署到测试机（默认端口 4318）
pnpm deploy:dev:web EV2
# 自定义端口或复用已有产物
pnpm deploy:dev:web EV2 --port 4318 --skip-build
```

网页必须用 `http://` 打开：本版 Agent 用明文 `ws://`，HTTPS 页面会阻止它。CSP 已写在 `index.html` 的 meta 标签里，静态服务不用另配。静态服务要把不存在的路径（`/assets/` 以外）回退到 `index.html`，否则会话地址直接打开或刷新会 404；nginx 写 `try_files $uri /index.html;`。http 下浏览器不注册 Service Worker，没有离线外壳或推送；页面开着时接收审批。

网页可以和 Agent 分开部署。种子安装默认 `allowedOrigins: ["*"]`；`host serve` 的配置需明确填写网页的精确 http(s) 来源（不带末尾斜杠）或 `"*"`，默认不变。访问仍需要一次性配对码和设备凭证，凭证不通过 cookie 发送。

连接未加密，只在信任的网络或自己的服务器上使用；公网安全组只放行自己的 IP。使用 Tailscale 时也用 tailnet 地址的 http 页面连接 ws Host；HTTPS / WSS 部署留到后续版本。

## 开发部署 Agent

```sh
# 先在调用环境设置可用的联网代理（如有需要）
pnpm deploy:dev:agent EV2
pnpm deploy:dev:agent EV2 --skip-build
```

命令接受 SSH 别名，本机打包后上传三个 tgz 和安装脚本到远端 `~/actspace-dev/`，从本地包安装，不发布 npm。安装脚本也支持 `ACTSPACE_PACKAGE_DIR=/path/to/packages sh install.sh`：目录必须恰有一个 `agent-cli-<版本>.tgz`，以及匹配版本的平台包；同时把平台包和主包传给 npm。Node 下载和其他依赖仍需要联网，registry 可用 `ACTSPACE_REGISTRY` 设置。升级时保留同一个环境变量。

网页脚本上传静态文件到 `~/actspace-web/`，再上传带回退的小静态服务 `scripts/web-static-server.py`，创建用户服务 `actspace-web-dev`（需要 python3）；需预先开启 linger，未开启时脚本会打印 `sudo loginctl enable-linger <用户名>`。两条命令都会清空各自的上传目录，失败会指出步骤。

仅部署到测试机 `EV2`，不要使用日常机器 `EV`。试装结束且不需继续使用时：

```sh
ssh EV2 'systemctl --user disable --now actspace-agent actspace-web-dev'
```

常用管理命令：`host status`、`host devices`、`host revoke --device <id>`、`host stop`（都需要 `--config dev-host.config.json`）。Ctrl+C / `host stop` 是优雅停止，会等进行中的 Run（包括卡在审批的）结束；急着停就用 `host stop --force`。

## 图标生成

图标源文件：`public/icons/icon.svg`（圆角，用于 any）与 `scripts/icon-full-bleed.svg`（直角铺满，用于 maskable 与 apple-touch-icon，字母在 80% 安全区内）。PNG 由无头 Chrome 渲染，在 `apps/web` 目录运行：

```sh
./scripts/gen-icons.sh
```

脚本内核心命令（每个尺寸一次，页面里只放一张 `<img>`，背景透明）：

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars \
  --default-background-color=00000000 --allow-file-access-from-files \
  --screenshot=public/icons/icon-512.png --window-size=512,512 file:///tmp/i.html
```

输出：`icon-192.png`、`icon-512.png`（来自 icon.svg）、`icon-maskable-512.png`、`apple-touch-icon.png` 180px（来自 icon-full-bleed.svg，无透明通道）。
