---
title: "设置与本地数据"
description: "找到常用配置，理解会话、凭据和工作区文件各自保存什么。"
group: "settings-development"
order: 1
updatedAt: 2026-12-13
draft: false
---

从左下角打开设置。设置按偏好、能力、活动和系统分组，修改前先确认它影响当前会话还是全局默认值。

## 设置入口

| 页面 | 主要内容 |
| --- | --- |
| 通用 | 新会话权限、对话显示、个人偏好、Agent 指令和快捷键 |
| 外观 | 桌面应用主题、字体和字号 |
| 模型 | 服务商连接和各用途的模型选择，包括会话默认、子智能体和看图 |
| 工具 | 图片生成、图片分析、语音播放、文档解析，以及代码库、终端和浏览器等工具开关 |
| 搜索与网页读取 | 搜索通道、联网搜索和网页读取 |
| Agent 服务器 | 添加服务器、管理连接和模型 |
| 渠道 | 为 Space 接入飞书、GitHub、邮箱等消息来源 |
| 使用统计 | 请求、Token、费用和工具活动 |
| Harness 统计 | 查看 Harness 运行情况 |
| 归档 | 查找并恢复归档会话和 Space |
| 资源占用 | 查看进程占用，开关悬浮窗 |
| 更新 | 检查版本和本机源码更新相关操作 |

工具开关从下一次模型请求开始生效。浏览器和英语学习等可选插件需要先到“扩展 → 插件”里启用并重启，加载后才会显示相应设置。

![设置导航与通用设置](../../assets/screenshots/docs/settings-navigation.png)

*设置导航与通用设置。*

## 三类本地数据

工作区文件在你选择的目录里，Agent 对它们的修改会直接影响该目录。会话日志、设置和会话附件位于 ActSpace 的主目录 `~/.actspace/` 中；后台进程和播放队列属于运行时资源，不随会话日志永久保存。

主目录里你会直接打开的文件有：`AGENTS.md`（给所有项目用的全局规则）、`skills/`（你自己放的和在设置里安装的 Skill）、`host.json`（服务启动配置）、`service-settings.json`（服务设置）、`secrets.json`（密钥）。会话在 `sessions/`，附件在 `artifacts/`，Agent 写的插件在 `harness/`，可以整个删掉、会自动重建的数据在 `cache/`。命令行和桌面端共用这个目录。要换位置，启动前设置环境变量 `ACTSPACE_HOME`。桌面端另有一个只属于这台电脑上桌面应用的目录（macOS 是 `~/Library/Application Support/ActSpace/`），保存窗口位置、客户端偏好和本地更新配置。

凭据由本机 Agent 服务保存到主目录的 `secrets.json`，是权限受限的本机明文文件。备份项目目录不会自动备份应用会话。分享诊断信息时不要附带完整凭据文件。旧版桌面端保存的服务器配对凭据不能直接沿用，需要重新配对。

## 规则文件

Agent 每轮会读两组规则文件，全局的在前、项目的在后。全局规则是 `~/.actspace/AGENTS.md` 和 `~/.agents/AGENTS.md`；项目规则从工作区所在 Git 仓库的根目录读到工作区目录，每一层依次读 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md`、`CLAUDE.local.md`。内容完全相同的文件只保留一份，每组合计最多读 64 KB，超出的文件会被跳过，目前界面上不会提示。不会读 `~/.claude/CLAUDE.md`。上下文面板里每个规则文件单独一项，能看到它的路径。

## 从源码运行时的数据目录

用 `pnpm dev` 启动的开发版默认不碰真实数据：它用 `~/.actspace-dev/` 和 `…/ActSpace Dev/`，初始化时只尝试从 `~/.actspace/` 复制 `settings.json` 和 `workspaces.json`，不会复制服务配置或密钥。桌面端首次创建的默认工作目录是 `~/.actspace-dev-workspace/`，正式版是 `~/.actspace-workspace/`。启动时终端会打印这两个目录。想让开发版读写真实数据，启动前自己设置 `ACTSPACE_HOME=$HOME/.actspace`。旧的环境变量 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 不再支持，设置了会直接报错，改用 `ACTSPACE_HOME`。

## 整理与排障

减少侧栏任务可以使用[归档](../sessions/)，不会删除项目文件。更换服务商时可以保留历史会话和统计记录，只需重新建立可用连接。

遇到数据或启动问题，先记录复现步骤和错误，再按[常见问题](../troubleshooting/)排查。不要把清空应用数据作为默认修复方式。
