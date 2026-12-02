# D 验收（步骤）

执行者先读：
- `AGENTS.md`；
- [计划](README.md) 的「约束」；
- [规范](../../../design-docs/frontend/front-web-pwa客户端规范.md) 第 5–9 节。

只写 `tmp/mobile-web/acceptance/`，不改代码。发现问题时记下来、截图，然后继续往下验，不要自己修。

## 1. 命令检查

```
tmp/mobile-web/locked.sh pnpm build:web
pnpm --filter @actspace/web typecheck
pnpm --filter @actspace/web test
pnpm --filter @actspace/agent-host test
pnpm --filter @actspace/agent-cli test
pnpm test:agent-cli:release
node --test scripts/test/dev-deploy.test.mjs
pnpm check:frontend-tokens
pnpm check:frontend-theme
pnpm check:docs
pnpm lint
```

每条的输出存到 `tmp/mobile-web/acceptance/cmd-<名字>.log`。期望全部通过。

## 2. 准备环境

**浏览器**

- 在 `tmp/mobile-web/pw/` 里装 Playwright（先设代理），用 Chromium。
- 手机视口：390×844，`isMobile: true`，`hasTouch: true`。
- 宽屏视口：1440×900。

**网页**

```
pnpm deploy:dev:web EV2
```

网页地址是 `http://43.142.183.224:4318/`。以下都在这个地址上验。

**服务器 1：EV2，真实模型**

1. 执行 `pnpm deploy:dev:agent EV2`。
2. 在 EV2 上用 `actspace-agent model add` 配 DeepSeek。
   - key 取本机 `~/.actspace/secrets.json` 的 `deepseek` 字段，用 `python3 -I` 读。
   - key 不打印到输出或日志里。
3. 重启服务，执行 `actspace-agent pair --address 43.142.183.224`，得到连接码。

**服务器 2：本机 mock**

- 用 `apps/web/README.md` 的方法起一个 `host serve --mock`，监听 `127.0.0.1:4417`，`allowedOrigins: ["*"]`。
- 配置文件放在 `tmp/mobile-web/hosts/mock/`。
- 网页和这台服务器都在本机浏览器里，所以连 `ws://127.0.0.1:4417/rpc` 就行。

**服务器 3：本机只当「手」**

- 同上，但不配 `providers`，监听 `127.0.0.1:4418`。
- 配置文件放在 `tmp/mobile-web/hosts/hand/`。

## 3. 逐项检查

每项写「通过 / 不通过 / 没覆盖」，并附截图路径。截图存在 `tmp/mobile-web/acceptance/shots/`，文件名用项目编号。没特别说明的项都在手机视口、浅色下做；最后一项单独做深色和宽屏。

| # | 操作 | 期望 |
|---|---|---|
| 1.1 | 首次打开网页 | 直接是连接页；底部有「连接未加密」提示 |
| 1.2 | 粘贴 `actspace://abc` 后点连接 | 输入框下方提示「这不是连接码…」 |
| 1.3 | 粘贴 EV2 的连接码，把配对码改错一位 | 提示配对码无效或过期 |
| 1.4 | 手填 `127.0.0.1:4999` 和任意配对码 | 提示连不上，文案里没有 HTTPS 和 `allowedOrigins` |
| 1.5 | 在 EV2 上重新 `pair`，粘贴正确的连接码 | 进入会话列表，服务器胶囊显示 EV2 的主机名和绿点 |
| 2.1 | 设置 → 添加服务器 → 手填 mock 的地址和配对码 | 成功；当前服务器变成 mock |
| 2.2 | 再添加「手」那台 | 成功；列表里有「这台服务器还没配置模型…」说明，没有新建输入框 |
| 2.3 | 点服务器胶囊 | 弹出三台服务器；当前那台打勾；「手」那台显示「没配模型」；最下面有「添加服务器」 |
| 2.4 | 切到 EV2 | 列表换成 EV2 的会话 |
| 3.1 | 在 EV2 列表底部输入「列出 ~/workspace 下的文件，并说明每个是什么」，发送 | 进入会话页；思考、工具组、回复实时出现；顶栏「运行中」 |
| 3.2 | 等这一轮做完 | 过程折叠成「工作了 N 秒 ›」，点开能看到工具行；回复在外面；顶栏「空闲」或「已完成」 |
| 3.3 | 返回列表 | 这个会话在列表里，状态正确 |
| 4.1 | 输入两行文字（用换行） | 输入框长高；手机视口下回车只换行 |
| 4.2 | 发一个耗时的任务（如「每隔 2 秒打印一次时间，共 30 次」），运行中点停止 | 运行停止；主按钮变回发送 |
| 4.3 | 运行中再发一条消息 | 出现在排队托盘；点「撤回」后消失 |
| 4.4 | 打开小菜单，选另一个模型；权限选「完全权限」 | 胶囊显示新模型；刷新页面后权限仍是「完全权限」；改回「自动」（即 `default`） |
| 5.1 | 「自动」权限下，让 Agent 运行 `touch /tmp/mobile-approval-test` | 对话里出现甲-3 审批卡：头行有服务器名，有命令块，按钮是「拒绝」「允许一次」 |
| 5.2 | 点「允许一次」 | 卡片变成「已允许一次」；Agent 继续执行 |
| 5.3 | 再触发一次，点「拒绝」 | 卡片变成「已拒绝」；输入框占位变「告诉 Agent 应该怎么做…」并获得焦点 |
| 6.1 | 在 EV2 开两个会话 A、B。打开 A，让 B 触发审批（先在 B 里发出指令再回到 A） | 底部弹出「另一个会话在等你审批」，有 EV2 服务器标签和 B 的标题 |
| 6.2 | 下滑或点遮罩关掉面板 | 面板消失；返回列表后 B 行是浅琥珀底和「等你审批」 |
| 6.3 | 切到 mock 服务器，让 EV2 的 B 再触发一次审批 | mock 的列表页弹出面板，标签是 EV2；服务器胶囊里有「另 1 台等你」 |
| 6.4 | 点「去会话」 | 切到 EV2，打开 B，审批以卡片形式出现在对话里 |
| 6.5 | 同时让两个会话等审批 | 面板底部写「还有 1 个审批在排队」；处理一个后自动换下一个 |
| 7.1 | 停掉 mock 服务器的进程 | 胶囊和切换面板里 mock 显示重连中 / 连不上；其他服务器不受影响 |
| 7.2 | 重新启动 mock | 自动恢复成已连接 |
| 7.3 | 在 mock 上 `host devices` 后 `host revoke --device <网页的设备>` | mock 显示「已被移除」，文案和规范一致 |
| 8.1 | 设置 → 点 EV2 → 改名为「测试机」 | 列表、胶囊、审批标签都显示「测试机」 |
| 8.2 | 移除「手」那台：先取消一次，再确认 | 取消时什么也不变；确认后它从列表消失；确认文案提到 `actspace-agent revoke` |
| 8.3 | 外观切浅色 / 深色 / 跟随系统 | 三态都生效；刷新后保持 |
| 9.1 | 在页面里执行 `navigator.serviceWorker.getRegistrations()` | 返回空数组（http 下不注册） |
| 9.2 | 查看 `index.html` | 有 CSP 的 meta，`connect-src` 包含 `ws:` |
| 9.3 | 看各页是否有横向滚动、有没有玻璃模糊效果 | 都没有 |
| 10.1 | 深色下截连接、列表、会话、审批卡、审批面板、切换面板、设置七屏；宽屏下截列表 + 会话两栏 | 和三份 demo 选中方向一致：发丝边框、墨色主按钮、拒绝不是红色 |

## 4. 报告

写到 `tmp/mobile-web/acceptance/report.md`，内容：

- 第 1 节每条命令的结果；
- 第 3 节的表，加上结果列和截图列；
- 不通过的项：复现步骤和实际表现；
- 没覆盖的项：写明原因。

## 5. 清理（一定要做）

- EV2：
  - `actspace-agent model` 删除模型配置，或者直接删掉 `~/.actspace/env` 里的 key 那一行，确认没有 key 留在服务器上；
  - `systemctl --user disable --now actspace-agent actspace-web-dev`。
- 本机：停掉 mock 和「手」两个 Host 进程。
- 在报告最后写清楚清理做了哪些步骤。

## 6. 留给用户的真机检查（写进 PR 描述）

用户用 iPhone Safari 打开 EV2 上的网页（主会话重新部署并开启服务后再做）：

1. 粘贴连接码配对，看会话列表。
2. 发一条指令，看回复的流式效果。
3. 处理一次审批：对话里的卡片和底部面板各处理一次。
4. 把网页「添加到主屏幕」，从主屏幕打开后再看一遍连接和列表。
5. 横竖屏各看一眼；键盘弹出时输入框不被遮挡。
