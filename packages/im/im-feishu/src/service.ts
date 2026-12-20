import { createHash } from "node:crypto";
import type { WSClient } from "@larksuiteoapi/node-sdk";
import type { ExternalEvent, OutboundReply, RouteTarget, SourceAbortSignal, SourceConfigSchema, SourceHost, SourcePlugin, SourceReceiveResult, SourceRuntimeAccount, SourceTestInput, SourceTestResult } from "@actspace/shared";
import { runAccounts, waitForAbort } from "./accounts.js";
import { SOURCE_TEXTS } from "./texts.js";

export type FeishuMessage = {
  sender: { sender_id?: { open_id?: string }; sender_type?: string };
  message: { message_id: string; chat_id: string; chat_type: string; create_time: string; message_type: string; content: string; mentions?: { id?: { open_id?: string }; key?: string }[] };
};
export const configSchema: SourceConfigSchema = {
  account: [{ key: "appId", label: "App ID", type: "text", required: true }, { key: "secret", label: "App Secret", type: "secret", required: true }],
  // 群不在字段表里：渠道按群分流（`channel.route`），用户在接入页的「按群指定」里选，托管订阅里才有 `chats` / `excludeChats`。
  filter: [{ key: "senders", label: "限定发送人 open_id", type: "list", advanced: true }],
};
/** 列群最多翻这么多页（每页 100 个），防止异常数据让「检查连接」和「刷新」一直翻下去。 */
const CHAT_PAGES = 20;
const CHAT_PERMISSION_CODES = new Set([99991672, 99991679]);
const CHAT_PERMISSION_ERROR = "没有读取群列表的权限。到飞书开放平台给应用加上「获取群组信息」权限，再点刷新。";
const CHAT_FAILED_ERROR = "读取群列表失败，请稍后再点刷新。";

export interface FeishuConnection {
  botId(): Promise<string>;
  /** 应用名（`bot/v3/info` 的 `app_name`），取不到是 `undefined`。 */
  botName(): Promise<string | undefined>;
  /** 机器人所在的群（群 ID 和群名）；没有权限、取不到时抛带中文原因的错误。 */
  chats(): Promise<readonly RouteTarget[]>;
  start(handler: (event: FeishuMessage) => Promise<void>, report: (connected: boolean) => void): Promise<void>;
  close(): void;
  reply(messageId: string, text: string, uuid: string): Promise<"sent" | "gone">;
}
export type FeishuConnectionFactory = (account: SourceRuntimeAccount) => FeishuConnection;

// The SDK and what it pulls in are about 7 MB of code. It loads on the first call that talks to Feishu, so a Host with no Feishu channel never loads it.
let sdk: Promise<typeof import("@larksuiteoapi/node-sdk")> | undefined;
const loadSdk = () => sdk ??= import("@larksuiteoapi/node-sdk");

function sdkConnection(account: SourceRuntimeAccount): FeishuConnection {
  const appId = account.config.appId;
  const appSecret = account.secret;
  if (typeof appId !== "string" || !appId || !appSecret) throw new Error("请填写飞书 App ID 和 App Secret。");
  const create = async () => {
    const lark = await loadSdk();
    const options = { appId, appSecret, loggerLevel: lark.LoggerLevel.fatal };
    return { lark, options, client: new lark.Client(options) };
  };
  let created: ReturnType<typeof create> | undefined;
  const open = () => created ??= create();
  let ws: WSClient | undefined;
  let closed = false;
  let info: Promise<{ code: number; bot?: { open_id?: string; app_name?: string } }> | undefined;
  const botInfo = () => info ??= open().then(({ client }) => client.request<{ code: number; bot?: { open_id?: string; app_name?: string } }>({ method: "GET", url: "/open-apis/bot/v3/info" }));
  return {
    async botId() {
      const response = await botInfo();
      if (response.code !== 0 || !response.bot?.open_id) throw new Error("无法获取机器人身份，请开启机器人能力并检查应用凭据。");
      return response.bot.open_id;
    },
    async botName() {
      const name = (await botInfo()).bot?.app_name;
      return typeof name === "string" && name ? name : undefined;
    },
    async chats() {
      const { client } = await open();
      const targets: RouteTarget[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < CHAT_PAGES; page++) {
        type ChatPage = { code?: number; msg?: string; data?: { items?: { chat_id?: string; name?: string }[]; has_more?: boolean; page_token?: string } };
        let response: ChatPage;
        try {
          response = await client.request<ChatPage>({ method: "GET", url: "/open-apis/im/v1/chats", params: { page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) } });
        } catch (error) {
          // 没权限时飞书回 HTTP 400 和错误码，SDK 抛出带 response 的错误。
          const body = (error as { response?: { data?: ChatPage } }).response?.data;
          throw new Error(body?.code !== undefined && CHAT_PERMISSION_CODES.has(body.code) ? CHAT_PERMISSION_ERROR : CHAT_FAILED_ERROR);
        }
        if (response.code !== 0) throw new Error(response.code !== undefined && CHAT_PERMISSION_CODES.has(response.code) ? CHAT_PERMISSION_ERROR : CHAT_FAILED_ERROR);
        for (const item of response.data?.items ?? []) if (item.chat_id) targets.push({ key: item.chat_id, label: item.name || item.chat_id });
        if (!response.data?.has_more || !response.data.page_token) break;
        pageToken = response.data.page_token;
      }
      return targets;
    },
    async start(handler, report) {
      const { lark, options } = await open();
      // close() may have run while the SDK was loading; a socket opened after it would never be closed.
      if (closed) return;
      ws = new lark.WSClient({ ...options, onReady: () => report(true), onReconnected: () => report(true), onReconnecting: () => report(false), onError: () => report(false) });
      await ws.start({ eventDispatcher: new lark.EventDispatcher({}).register({ "im.message.receive_v1": handler }) });
    },
    close() { closed = true; ws?.close({ force: true }); },
    async reply(messageId, text, uuid) {
      const result = await (await open()).client.im.message.reply({ path: { message_id: messageId }, data: { msg_type: "text", content: JSON.stringify({ text }), uuid } });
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
      // 托管订阅里默认 Space 那条带 `excludeChats`：被指定到别的 Space 的群不收（V1-07 第 5 节）。
      !(Array.isArray(s.filter.excludeChats) && s.filter.excludeChats.includes(message.chat_id)) &&
      (!Array.isArray(s.filter.senders) || !s.filter.senders.length || s.filter.senders.includes(senderId)));
    if (!matches.length) return "filtered";
    let text: string = message.message_type === "image" ? SOURCE_TEXTS.image : SOURCE_TEXTS.unsupported;
    if (message.message_type === "text") {
      const content = JSON.parse(message.content) as { text?: string };
      text = content.text ?? "";
    }
    // 飞书推来的消息只带 open_id，不带名字；不去查通讯录（要额外权限），发送者名字直接用这个渠道的名字。
    // open_id 只留在 `sender.id` 里给过滤和去重用，界面和给协调 Agent 的消息都写渠道名。
    const event: ExternalEvent = { id: message.message_id, subscriptionIds: matches.map(s => s.id), account: account.id, conversation: message.chat_id, sender: { id: senderId, name: account.name, human: true }, addressed, at: new Date(Number(message.create_time)).toISOString(), text, replyAddress: { messageId: message.message_id } };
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
    try {
      await connection.botId();
      // 应用名和群数都只是锦上添花：取不到就少说一句，不让它们把「连接正常」变成失败。
      const name = await connection.botName().catch(() => undefined);
      const count = await connection.chats().then(chats => chats.length, () => undefined);
      return { ok: true, message: name ? `连接正常，机器人「${name}」${count === undefined ? "" : `在 ${count} 个群里`}` : "连接正常" };
    }
    catch { return { ok: false, message: "飞书验证失败。请检查 App ID、App Secret、机器人能力和网络连接。" }; }
    finally { connection.close(); }
  }

  /** 「按群指定」的可选项：机器人所在的群。失败的原因（比如没开权限）原样抛给界面。 */
  async routeTargets(account: SourceRuntimeAccount): Promise<readonly RouteTarget[]> {
    if (typeof account.config.appId !== "string" || !account.config.appId || !account.secret) throw new Error("请填写飞书 App ID 和 App Secret。");
    const connection = this.factory(account);
    try { return await connection.chats(); }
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
