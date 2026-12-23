# Electron macOS 临时签名的顺序与整包验证

来源：`docs/histories/2026-06/20260603-2046-macos-ad-hoc-dmg-signing.md`

## 核心概念

早期脚本对最外层应用一次性递归临时签名时，在 Electron 的嵌套组件上遇到过下面的错误。

```txt
bundle format is ambiguous (could be app or framework)
```

这不是业务代码的问题，而是签名工具在递归判断嵌套 bundle 类型时碰到了 Electron runtime 的特殊结构。

## 当前脚本的处理顺序

[打包脚本](../../../scripts/release-package.sh)按配置选择签名方式。区分递归**签名**与递归**验签**，也要看目标是嵌套组件还是外层应用。

1. 临时签名按 `Contents/Frameworks` 下每个 `.framework` 和 `.app` 分别执行 `--deep --sign -`，保留 Resources 中 nono 的原始签名。
2. 接着浅签主可执行文件，最后浅签外层应用。中途的 `--verify --no-strict` 只是初检。
3. Developer ID 分支另行处理随包程序、Python、权限声明和外层应用，配置身份与公证是两个步骤。
4. 随包服务、浏览器组件、Python 等校验后，两条签名路径都要对整包执行 `codesign --verify --deep --strict`。

## 关键边界

- `ad-hoc` 签名没有 Apple 开发者身份，`TeamIdentifier` 为空。
- `ad-hoc` 不等于 notarization，不能当作面向公众分发的正式安装包。
- `signed: false` 可以继续表示“不是 Developer ID 正式签名”；用 `signature: "ad-hoc"` 单独标明本地临时签名状态。
- 公证分支要求 Developer ID 签名，提交后还需装订并验证结果。

## 签名之后，不要在包里运行会写文件的东西

2026-11 补充（来源：`docs/histories/2026-11/20261113-2100-python-verify-pycache.md`）。

签名会把 `.app` 里每个文件的哈希封进去，之后包里多一个文件、改一个文件，`codesign --verify` 就报：

```txt
a sealed resource is missing or invalid
```

`release-package.sh` 签完名后，为了确认随包 Python 能用，会用它去 `import openpyxl, docx, pptx, PIL…`。Python 导入时默认在每个包旁边写 `__pycache__/*.pyc`，一次验证就往已签名的包里写了 700 多个文件。打包脚本本身不在验证之后再校验签名，所以打包「成功」，直到本地更新启动前的 `codesign --verify` 才失败。

- 签名后还要在包里跑的检查，必须保证只读。Python 用 `-B`。
- 随包 shim 带 `-E`（忽略所有 `PYTHON*` 环境变量），所以 `PYTHONDONTWRITEBYTECODE=1` 在这里不起作用，只能传参数。
- 包内所有检查跑完之后，再 `codesign --verify` 一次，让这类问题在打包阶段就失败。

## 可迁移经验

1. 写清每个签名命令处理的具体对象和顺序，避免重签外层时意外改变内部组件。
2. 检查工具本身也可能产生文件。最后一次验签应放在这些检查之后。
3. 分发判断要同时核对清单里的 `signed`、`notarized`、`signature`。

## 自检问题

- 为什么 `ad-hoc` 签名不能被描述成“已签名分发包”？
- 哪个步骤允许先做宽松检查？怎么保证整包的严格验证仍然执行？
- 用随包解释器导入依赖后，怎样确认应用内容没有变化？
- 签名之后脚本里还跑了哪些包内程序？它们会不会写文件？
