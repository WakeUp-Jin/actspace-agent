# @actspace/local-entrance

全局插件 `local-entrance` 提供 `local.entrance` 服务。外部引擎运行器用 `issueToken(sessionId)` 签发每轮口令，结束后调用 `revoke()`；口令只存内存，32 字节随机数以 base64url 编码。未带口令为用户身份，无效或撤销的口令返回 `INVALID_TOKEN`。

入口为 `homePath(dataRoot, "run", "entrance.sock")`（目录 0700，套接字 0600）；路径的字节数不到 100 才用这个位置；数据目录太深（或 macOS 临时目录很长）时改用 `/tmp/actspace-<uid>-<数据目录哈希>/entrance.sock`（目录 0700，已存在的目录必须是自己的、不是链接），同一个数据目录总是得到同一个地址，`address` 如实报出，关闭时一并删掉这个目录。Windows 使用按数据目录隔离的命名管道。入口起不来（目录不可写、路径不合法等）不拖垮 Host：插件记一条日志，改发布一个替身服务（`unavailableLocalEntrance`），方法登记和口令照常，只是没人在听，`actspace` 命令连不上，退出码 3。启动替换同名残留文件，插件卸载关闭客户端、清空口令并移除套接字。一行一条 JSON，请求包含 `id`、`method`、`params` 和可选 `token`；回应包含 `id`、`ok`，以及 `result` 或 `error: {code, message}`。单行超过 1 MB 返回 `REQUEST_TOO_LARGE` 并断开。

`register(method, handler)` 返回注销函数，方法必须符合分段的小写名称，重名拒绝。`EntranceError` 的错误码原样返回，其他异常记日志并返回 `INTERNAL`。内置的 `meta.skill` 读取 `context.texts` 的 `system/space/actspace-command-manual`；文字由 `tool-space` 的全局入口插件登记，与给引擎的手册同源。

`cliBinDir` 优先找 Electron `process.resourcesPath/app/actspace-cli/bin`，开发时回到同能力目录下的 `actspace-cli/bin`；同时检查启动脚本和 `actspace.mjs`，找不到返回 `undefined`。开发使用前执行 `pnpm --filter @actspace/actspace-cli build`。安装包由 `scripts/release-package.sh` 构建并复制这个目录，无额外 Node 或 `node_modules`。

公开 API：`LocalEntranceService`、`EntranceCaller`、`EntranceHandler`、`EntranceError`、`LOCAL_ENTRANCE_SERVICE`；`startLocalEntrance` 用于无 Cordis 的协议测试与嵌入。

验证：`pnpm --filter @actspace/local-entrance test`、`pnpm --filter @actspace/local-entrance typecheck`。
