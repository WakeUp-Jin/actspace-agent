# @actspace/actspace-cli

`actspace` 是本机入口的轻量客户端，入口地址取 `ACTSPACE_ENTRANCE`，成员口令取 `ACTSPACE_TOKEN`（未设置时不发送）。它不接收发信人或 Space 身份参数，身份由入口解析。

支持 `space message`、`space board` 及其 `update-task` / `post-notice` / `withdraw-notice` 子命令、`space present`、`--skill` 和 `--version`。正文省略或为 `-` 时从标准输入读取；完整用法、输出和例子由 `actspace --skill` 返回，和引擎系统提示使用同一份手册。

成功时标准输出为 result 的 JSON，退出码 0（手册是 JSON 字符串）；入口错误在标准错误输出 `code: message`，退出码 1；用法错误输出当前子命令用法，退出码 2；无法连接时输出「连不上 ActSpace，它可能没在运行」，退出码 3。`--version` 直接本地打印版本号，不连接入口。

`pnpm --filter @actspace/actspace-cli build` 用 esbuild 生成独立的 `bin/actspace.mjs`，运行无需 `node_modules`。`bin/actspace` 和 `bin/actspace.cmd` 优先使用 `ACTSPACE_NODE`，只在这次命令的进程环境设置 `ELECTRON_RUN_AS_NODE=1`；未设置时使用系统 `node`。发布脚本复制整个 `bin/` 至安装包的 `resources/app/actspace-cli/bin`，脚本和 JS 无需额外 Mach-O 签名。

验证：`pnpm --filter @actspace/actspace-cli test`、`pnpm --filter @actspace/actspace-cli build`、`pnpm --filter @actspace/actspace-cli typecheck`。测试自动生成单文件入口，并用真实子进程连接假套接字入口，检查每条命令和退出码。
