---
title: "Agent 名册"
description: "名册里的每个 Agent 有自己的名字、模型和配置。自进化改出来的东西归到它身上，下次直接找它。"
group: "agents-space"
order: 1
updatedAt: 2026-12-19
draft: false
---

Agent 名册在左栏顶部。名册里的每个 Agent 有自己的名字、模型和配置；[Harness 自进化](../harness-evolution/)只改它自己，不影响所有人共用的底座。

![Agent 名册：我的 Agent、Claude Code、Codex、几个各有专长的 Agent，以及服务器上的 Agent](../../assets/screenshots/home/agent-roster.png)

*Agent 名册。（示例数据）*

## 名册里有什么

| 类型 | 说明 |
| --- | --- |
| 我的 Agent | 名册里的第一个 Agent。以前攒在全局配置里的自进化成果都在它身上。 |
| 你新建的 Agent | 起个名字，选模型，写一句它负责什么。之后它的自进化只改它自己。 |
| Claude Code、Codex | 本机装了这两个命令行工具时，它们会作为外部引擎出现在名册里。 |
| 服务器上的 Agent | 已连接的服务器会出现在名册里：配了模型的是 Agent，没配的是只借工具的「手」。见[服务器上的 Agent 与「手」](../servers-and-hands/)。 |

普通会话用的是底座，也就是应用自带的那套默认配置。底座不在名册里，自进化也不会改它。

## 和某个 Agent 开会话

新建会话时，可以在运行目标那一行的最前面选和谁开始。也可以在名册里点开某个 Agent，直接在它下面开新会话。属于某个 Agent 的会话，在左栏的行首带它的头像。

这样的会话用的是这个 Agent 自己的工具、提示词和模型。它和普通会话的其他用法一样。

## 普通会话里长出新的 Agent

在普通会话里让 Agent 修改自己（见[让 Agent 新增工具](../harness-tools/)），改出来的东西先只属于这条会话。修改合并成功后，会话里会出现一张卡片，问你要不要留下它。起个名字，点「留下」，它就进入名册，以后可以在别的会话和 Space 里用。

## 新建、编辑和删除

名册右上角的「新建」可以新建一个 Agent。每个 Agent 可以改名字、说明和模型。

Agent 名下的会话都空闲时，可以删除它，原来的会话保留为只读记录。

## 把 Agent 拉进 Space

一件事需要几个 Agent 配合时，新建一个 [Space](../space/)，从名册里选成员。同一个 Agent 可以进多个 Space。
