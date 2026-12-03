import { createHash } from "node:crypto";
import { Client, EventDispatcher, LoggerLevel, WSClient } from "@larksuiteoapi/node-sdk";
import type { ExternalEvent, OutboundReply, SourceAbortSignal, SourceConfigSchema, SourceHost, SourcePlugin, SourceReceiveResult, SourceRuntimeAccount, SourceTestInput, SourceTestResult } from "@actspace/shared";
import { runAccounts, waitForAbort } from "./accounts.js";
import { SOURCE_TEXTS } from "./texts.js";

export type FeishuMessage = {
  sender: { sender_id?: { open_id?: string }; sender_type?: string };
  message: { message_id: string; chat_id: string; chat_type: string; create_time: string; message_type: string; content: string; mentions?: { id?: { open_id?: string }; key?: string }[] };
};
export const configSchema: SourceConfigSchema = {
  account: [{ key: "appId", label: "App ID", type: "text", required: true }, { key: "secret", label: "App Secret", type: "secret", required: true }],
  filter: [{ key: "chats", label: "限定群 ID", type: "list" }, { key: "senders", label: "限定发送人 open_id", type: "list" }],
};

export interface FeishuConnection {
  botId(): Promise<string>;
  start(handler: (event: FeishuMessage) => Promise<void>, report: (connected: boolean) => void): Promise<void>;
  close(): void;
  reply(messageId: string, text: string, uuid: string): Promise<"sent" | "gone">;
}
export type FeishuConnectionFactory = (account: SourceRuntimeAccount) => FeishuConnection;

function sdkConnection(account: SourceRuntimeAccount): FeishuConnection {
  const appId = account.config.appId;
  if (typeof appId !== "string" || !appId || !account.secret) throw new Error("请填写飞书 App ID 和 App Secret。");
  const options = { appId, appSecret: account.secret, loggerLevel: LoggerLevel.fatal };
  const client = new Client(options);
  let ws: WSClient | undefined;
  return {
    async botId() {
      const response = await client.request<{ code: number; bot?: { open_id?: string } }>({ method: "GET", url: "/open-apis/bot/v3/info" });
      if (response.code !== 0 || !response.bot?.open_id) throw new Error("无法获取机器人身份，请开启机器人能力并检查应用凭据。");
      return response.bot.open_id;
    },
    async start(handler, report) {
      ws = new WSClient({ ...options, onReady: () => report(true), onReconnected: () => report(true), onReconnecting: () => report(false), onError: () => report(false) });
      await ws.start({ eventDispatcher: new EventDispatcher({}).register({ "im.message.receive_v1": handler }) });
    },
    close() { ws?.close({ force: true }); },
    async reply(messageId, text, uuid) {
      const result = await client.im.message.reply({ path: { message_id: messageId }, data: { msg_type: "text", content: JSON.stringify({ text }), uuid } });
      if (result.code === 230011 || result.code === 230001) return "gone";
      if (result.code !== 0) throw new Error("飞书回复失败，请检查发送消息权限和网络后重试。");
      return "sent";
    },
  };
}

export class FeishuSource implements SourcePlugin {
  readonly kind = "feishu";
  readonly configSchema = configSchema;
  readonly registered = true;
  constructor(private readonly factory: FeishuConnectionFactory = sdkConnection) {}

  async receive(host: SourceHost, account: SourceRuntimeAccount, botId: string, data: FeishuMessage): Promise<SourceReceiveResult> {
    const { message, sender } = data;
    const senderId = sender.sender_id?.open_id;
    const addressed = message.chat_type === "p2p" || !!message.mentions?.some(m => m.id?.open_id === botId);
    if (sender.sender_type !== "user" || !senderId || senderId === botId || !addressed) return "filtered";
    const matches = host.configuration().subscriptions.filter(s => s.account === account.id &&
      (!Array.isArray(s.filter.chats) || !s.filter.chats.length || s.filter.chats.includes(message.chat_id)) &&
      (!Array.isArray(s.filter.senders) || !s.filter.senders.length || s.filter.senders.includes(senderId)));
    if (!matches.length) return "filtered";
    let text: string = message.message_type === "image" ? SOURCE_TEXTS.image : SOURCE_TEXTS.unsupported;
    if (message.message_type === "text") {
      const content = JSON.parse(message.content) as { text?: string };
      text = content.text ?? "";
    }
    const event: ExternalEvent = { id: message.message_id, subscriptionIds: matches.map(s => s.id), account: account.id, conversation: message.chat_id, sender: { id: senderId, human: true }, addressed, at: new Date(Number(message.create_time)).toISOString(), text, replyAddress: { messageId: message.message_id } };
    return host.receive(event);
  }

  async start(host: SourceHost, signal: SourceAbortSignal): Promise<void> {
    await runAccounts(host, signal, async (account, stop) => {
      const connection = this.factory(account);
      const close = () => connection.close();
      stop.addEventListener("abort", close, { once: true });
      try {
        const bot = await connection.botId();
        if (stop.aborted) return;
        await connection.start(async data => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const receive = this.receive(host, account, bot, data).catch(() => { host.report({ state: "error", accountId: account.id, reason: "飞书事件保存失败，请检查本地存储空间及权限。" }); throw new Error("飞书事件保存失败。"); });
          try {
            await Promise.race([receive, new Promise<void>(resolve => { timer = setTimeout(() => { host.report({ state: "error", accountId: account.id, reason: "飞书事件保存超过 2 秒，已转后台继续。此时退出应用可能丢失该事件。" }); resolve(); }, 2000); })]);
          } finally { clearTimeout(timer); }
        }, connected => host.report({ state: connected ? "connected" : "error", accountId: account.id, ...(connected ? {} : { reason: "飞书连接已断开，正在重连；请检查网络及长连接事件订阅设置。" }) }));
        await waitForAbort(stop);
      } finally { stop.removeEventListener("abort", close); close(); }
    });
  }

  async test(input: SourceTestInput): Promise<SourceTestResult> {
    if (!input.account?.config.appId || !input.account.secret) return { ok: false, message: "请填写飞书 App ID 和 App Secret，并启用机器人能力及长连接接收消息。" };
    const connection = this.factory(input.account);
    try { await connection.botId(); return { ok: true, message: "凭据有效。请在飞书开放平台启用长连接并订阅接收消息事件。" }; }
    catch { return { ok: false, message: "飞书验证失败。请检查 App ID、App Secret、机器人能力和网络连接。" }; }
    finally { connection.close(); }
  }

  async send(reply: OutboundReply): Promise<"sent" | "gone"> {
    if (!reply.account || !reply.replyAddress || typeof reply.replyAddress !== "object" || Array.isArray(reply.replyAddress) || !("messageId" in reply.replyAddress) || typeof reply.replyAddress.messageId !== "string") return "gone";
    const connection = this.factory(reply.account);
    try { return await connection.reply(reply.replyAddress.messageId, reply.text, createHash("sha256").update(reply.replyId).digest("hex").slice(0, 32)); }
    finally { connection.close(); }
  }
}
export type FeishuSourceService = FeishuSource;
export function createFeishuSource(): FeishuSource { return new FeishuSource(); }
