import type { SourceDefinition } from "@actspace/shared";

/**
 * 订阅的来源目录（mock）：和真实后端一样只给「字段表」，界面按它生成表单，不写死来源。
 * 渠道类来源（飞书、邮件、GitHub，账号字段表不空）照 V1-07 第 6.1 节：外面的字段、`advanced` 字段、`channel`（自动名字和分流）、
 * 邮件的 `accountPresets`；定时和 Webhook 没有账号，留在 Space 的订阅页。
 * webhook 的签名密钥是 `secret` + `generate`：留空保存时由系统生成，明文只在那次返回里带一次。
 */
const EMAIL_PRESET_VALUES = (imap: string, smtp: string, smtpPort = 465, smtpSecure = true) => ({
  imapHost: imap, imapPort: 993, imapSecure: true, smtpHost: smtp, smtpPort, smtpSecure,
});

export const MOCK_SOURCES: readonly SourceDefinition[] = Object.freeze([
  {
    kind: "feishu",
    displayName: "飞书",
    supportsReply: true,
    channel: { nameFrom: "appId", route: { label: "群", field: "chats", targets: "source" } },
    configSchema: {
      account: [
        { key: "appId", label: "App ID", type: "text", required: true, placeholder: "cli_xxxxxxxxxxxx" },
        { key: "secret", label: "App Secret", type: "secret", required: true },
      ],
      filter: [
        { key: "senders", label: "只收这些人的消息", type: "list", advanced: true, placeholder: "一行一个 open_id，例如 ou_3f2a…", description: "空着就是谁的消息都收。" },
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
    channel: { nameFrom: "login", route: { label: "仓库", field: "repositories", targets: "field" } },
    configSchema: {
      account: [
        { key: "login", label: "GitHub 用户名", type: "text", required: true, placeholder: "octocat" },
        { key: "token", label: "访问令牌", type: "secret", required: true, description: "需要读取 PR 和评论的权限；要回复还需要评论权限。" },
      ],
      filter: [
        { key: "repositories", label: "仓库", type: "list", required: true, placeholder: "一行一个 owner/repo" },
        { key: "events", label: "收哪些事件", type: "list", advanced: true, default: ["pulls", "comments", "reviews"], description: "pulls、comments、reviews，一行一个。" },
        { key: "mentionsOnly", label: "只收 @ 我的", type: "boolean", advanced: true, default: false },
        { key: "senders", label: "限定发送人", type: "list", advanced: true },
      ],
    },
  },
  {
    kind: "email",
    displayName: "邮件",
    supportsReply: true,
    channel: { nameFrom: "email" },
    accountPresets: [
      { field: "email", suffixes: ["qq.com", "foxmail.com"], values: EMAIL_PRESET_VALUES("imap.qq.com", "smtp.qq.com") },
      { field: "email", suffixes: ["163.com"], values: EMAIL_PRESET_VALUES("imap.163.com", "smtp.163.com") },
      { field: "email", suffixes: ["126.com"], values: EMAIL_PRESET_VALUES("imap.126.com", "smtp.126.com") },
      { field: "email", suffixes: ["yeah.net"], values: EMAIL_PRESET_VALUES("imap.yeah.net", "smtp.yeah.net") },
      { field: "email", suffixes: ["gmail.com"], values: EMAIL_PRESET_VALUES("imap.gmail.com", "smtp.gmail.com") },
      { field: "email", suffixes: ["icloud.com", "me.com"], values: EMAIL_PRESET_VALUES("imap.mail.me.com", "smtp.mail.me.com", 587, false) },
    ],
    configSchema: {
      account: [
        { key: "email", label: "邮箱地址", type: "text", required: true, placeholder: "you@qq.com" },
        { key: "secret", label: "授权码", type: "secret", required: true, description: "用邮箱的授权码登录，不支持 OAuth。" },
        { key: "imapHost", label: "IMAP 服务器", type: "text", required: true, advanced: true },
        { key: "imapPort", label: "IMAP 端口", type: "number", required: true, advanced: true, default: 993 },
        { key: "imapSecure", label: "IMAP 直接使用 TLS", type: "boolean", advanced: true, default: true },
        { key: "smtpHost", label: "SMTP 服务器", type: "text", required: true, advanced: true },
        { key: "smtpPort", label: "SMTP 端口", type: "number", required: true, advanced: true, default: 465 },
        { key: "smtpSecure", label: "SMTP 直接使用 TLS", type: "boolean", advanced: true, default: true },
      ],
      filter: [{ key: "senders", label: "发信人白名单", type: "list", required: true, placeholder: "一行一个完整邮箱地址", description: "白名单以外的邮件不收。" }],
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
