import type { SourceDefinition } from "@actspace/shared";

/**
 * 订阅的来源目录（mock）：和真实后端一样只给「字段表」，界面按它生成表单，不写死来源。
 * 字段、选项照终版 demo 的五个来源；webhook 的签名密钥是 `secret` + `generate`：留空保存时由系统生成，明文只在那次返回里带一次。
 */
export const MOCK_SOURCES: readonly SourceDefinition[] = Object.freeze([
  {
    kind: "feishu",
    displayName: "飞书",
    supportsReply: true,
    configSchema: {
      account: [
        { key: "appId", label: "App ID", type: "text", required: true, placeholder: "cli_xxxxxxxx" },
        { key: "appSecret", label: "App Secret", type: "secret", required: true },
      ],
      filter: [
        { key: "onlyAddressed", label: "只处理 @ 我的消息", type: "boolean", default: true },
        { key: "groups", label: "群聊", type: "list", description: "只看这些群；留空是所有群。" },
        { key: "people", label: "只看这些人", type: "list" },
      ],
    },
  },
  {
    kind: "schedule",
    displayName: "定时",
    supportsReply: false,
    configSchema: {
      account: [],
      filter: [
        { key: "mode", label: "重复方式", type: "select", required: true, default: "daily", options: [{ value: "daily", label: "每天" }, { value: "interval", label: "每隔一段时间" }, { value: "cron", label: "cron 表达式" }] },
        { key: "time", label: "时间", type: "text", placeholder: "09:00" },
        { key: "cron", label: "cron 表达式", type: "text", placeholder: "0 9 * * 1-5" },
        { key: "text", label: "到点发的话", type: "multiline", required: true },
      ],
    },
  },
  {
    kind: "github",
    displayName: "GitHub",
    supportsReply: true,
    configSchema: {
      account: [{ key: "token", label: "访问令牌", type: "secret", required: true, description: "需要读取 PR 和评论的权限；要回复还需要评论权限。" }],
      filter: [
        { key: "repo", label: "仓库", type: "list", required: true, placeholder: "owner/name" },
        { key: "events", label: "事件", type: "select", options: [{ value: "pr", label: "新 PR" }, { value: "comment", label: "评论" }, { value: "line", label: "行内评论" }] },
        { key: "onlyMe", label: "只看和我有关的", type: "boolean", default: false },
      ],
    },
  },
  {
    kind: "mail",
    displayName: "邮件",
    supportsReply: true,
    configSchema: {
      account: [
        { key: "addr", label: "邮箱地址", type: "text", required: true },
        { key: "imap", label: "收信服务器（IMAP）", type: "text", required: true, placeholder: "imap.example.com:993" },
        { key: "smtp", label: "发信服务器（SMTP）", type: "text", required: true, placeholder: "smtp.example.com:465" },
        { key: "password", label: "密码或授权码", type: "secret", required: true },
      ],
      filter: [{ key: "whitelist", label: "白名单", type: "list", required: true, description: "只收这些人的来信。" }],
    },
  },
  {
    kind: "webhook",
    displayName: "通用 webhook",
    supportsReply: false,
    configSchema: {
      account: [],
      filter: [
        { key: "template", label: "事件文字模板", type: "text", default: "{event} · {env} · {status}" },
        { key: "secret", label: "签名密钥", type: "secret", generate: true, description: "留空保存时由系统生成，只显示一次。" },
      ],
    },
  },
]);
