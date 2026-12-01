---
title: "设置与本地数据"
description: "找到常用配置，理解会话、凭据和工作区文件各自保存什么。"
group: "settings-development"
order: 1
updatedAt: 2026-09-19
draft: false
---

从左下角打开设置。设置按偏好、能力、活动和系统分组，修改前先确认它影响当前会话还是全局默认值。

## 设置入口

| 页面 | 主要内容 |
| --- | --- |
| 通用 | 通用偏好、任务模型默认值、多媒体和语音配置、快捷键 |
| 外观 | 桌面应用主题、字体和字号 |
| 模型 | 服务商连接、API Key 和模型目录 |
| 工具 | 文件、命令、联网和多媒体工具的开关及相关配置 |
| 子智能体 | 预设（通用、探索）与并发上限的说明，默认模型在“模型”页的“用途”里选 |
| 使用统计 | 请求、Token、费用和工具活动 |
| 归档会话 | 查找并恢复归档任务 |
| 更新 | 检查版本和本机源码更新相关操作 |

官网目前采用固定浅色样式；桌面应用的外观设置是独立功能。

![设置导航与通用设置](../../assets/screenshots/docs/settings-navigation.png)

*设置导航与通用设置。*

## 三类本地数据

工作区文件在你选择的目录里，Agent 对它们的修改会直接影响该目录。会话日志、设置和会话附件位于 ActSpace 的主目录 `~/.actspace/` 中；后台进程和播放队列属于运行时资源，不随会话日志永久保存。

主目录里你会直接打开的文件有：`AGENTS.md`（给所有项目用的全局规则）、`skills/`（你自己放的和在设置里安装的 Skill）、`settings.json`、`secrets.json`；会话在 `sessions/`，附件在 `artifacts/`，Agent 写的插件在 `harness/`，可以整个删掉、会自动重建的数据在 `cache/`。命令行和桌面端共用这个目录。要换位置，启动前设置环境变量 `ACTSPACE_HOME`。桌面端另有一个只属于这台电脑上桌面应用的目录（macOS 是 `~/Library/Application Support/ActSpace/`），放窗口位置、本地更新配置和这台电脑连过的远程 Host，卸载或清空它不会丢会话、设置和密钥。

凭据由主进程保存到主目录的 `secrets.json`，是权限受限的本机明文文件。备份或换电脑，带走整个主目录即可；备份项目目录不会自动备份应用会话；分享诊断信息也不应附带完整凭据文件。旧版本留在 `~/Library/Application Support/ActSpace/` 里的会话和设置不会被新版本读取，需要时手动复制到主目录里对应的新位置。

## 规则文件

Agent 每轮会读两组规则文件，全局的在前、项目的在后。全局规则是 `~/.actspace/AGENTS.md` 和 `~/.agents/AGENTS.md`；项目规则从工作区所在 Git 仓库的根目录读到工作区目录，每一层依次读 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md`、`CLAUDE.local.md`。内容完全相同的文件只保留一份，每组合计最多读 64 KB，超出的文件会被跳过，目前界面上不会提示。不会读 `~/.claude/CLAUDE.md`。上下文面板里每个规则文件单独一项，能看到它的路径。

## 从源码运行时的数据目录

用 `pnpm dev` 启动的开发版默认不碰真实数据：它用 `~/.actspace-dev/` 和 `…/ActSpace Dev/`，第一次使用时从 `~/.actspace/` 复制 `settings.json`、`secrets.json` 和 `workspaces.json`，之后不再同步。启动时终端会打印这两个目录。想让开发版读写真实数据，启动前自己设置 `ACTSPACE_HOME=$HOME/.actspace`。旧的环境变量 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 不再支持，设置了会直接报错，改用 `ACTSPACE_HOME`。

## 整理与排障

减少侧栏任务可以使用[归档](../sessions/)，不会删除项目文件。更换服务商时可以保留历史会话和统计记录，只需重新建立可用连接。

遇到数据或启动问题，先记录复现步骤和错误，再按[常见问题](../troubleshooting/)排查。不要把清空应用数据作为默认修复方式。
