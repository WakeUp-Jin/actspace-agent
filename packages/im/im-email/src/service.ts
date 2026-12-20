import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import type { FetchMessageObject, ImapFlow, MessageStructureObject } from "imapflow";
import type nodemailer from "nodemailer";
import type { OutboundReply, SourceAbortSignal, SourceAccount, SourceAccountPreset, SourceConfigSchema, SourceHost, SourcePlugin, SourceReceiveResult, SourceRuntimeAccount, SourceTestInput, SourceTestResult } from "@actspace/shared";
import { runAccounts, waitForAbort } from "./accounts.js";
import { SOURCE_TEXTS } from "./texts.js";

export const configSchema: SourceConfigSchema = {
  account: [
    { key: "email", label: "邮箱地址", type: "text", required: true },
    { key: "imapHost", label: "IMAP 服务器", type: "text", required: true, advanced: true },
    { key: "imapPort", label: "IMAP 端口", type: "number", required: true, default: 993, advanced: true },
    { key: "imapSecure", label: "IMAP 直接使用 TLS", type: "boolean", default: true, advanced: true },
    { key: "smtpHost", label: "SMTP 服务器", type: "text", required: true, advanced: true },
    { key: "smtpPort", label: "SMTP 端口", type: "number", required: true, default: 465, advanced: true },
    { key: "smtpSecure", label: "SMTP 直接使用 TLS", type: "boolean", default: true, advanced: true },
    { key: "secret", label: "密码或授权码", type: "secret", required: true, description: "仅支持密码或授权码，不支持 OAuth 登录。" },
  ],
  filter: [{ key: "senders", label: "发信人白名单", type: "list", required: true, description: "至少填写一个完整邮箱地址；不接收白名单以外的邮件。" }],
};
/**
 * 按邮箱后缀预填服务器（V1-07 C9），界面自己不写死任何邮箱服务器。Outlook 只支持 OAuth，第一版用不了，不放进来。
 * 多数是 IMAP 993 + TLS、SMTP 465 + TLS；iCloud 发信走 587 + STARTTLS，所以每一项都把端口和 TLS 写全。
 */
const preset = (suffixes: string[], imapHost: string, smtpHost: string, smtp: { port: number; secure: boolean } = { port: 465, secure: true }): SourceAccountPreset => ({
  field: "email", suffixes,
  values: { imapHost, imapPort: 993, imapSecure: true, smtpHost, smtpPort: smtp.port, smtpSecure: smtp.secure },
});
export const accountPresets: readonly SourceAccountPreset[] = [
  preset(["qq.com", "foxmail.com"], "imap.qq.com", "smtp.qq.com"),
  preset(["163.com"], "imap.163.com", "smtp.163.com"),
  preset(["126.com"], "imap.126.com", "smtp.126.com"),
  preset(["yeah.net"], "imap.yeah.net", "smtp.yeah.net"),
  preset(["gmail.com"], "imap.gmail.com", "smtp.gmail.com"),
  preset(["icloud.com", "me.com"], "imap.mail.me.com", "smtp.mail.me.com", { port: 587, secure: false }),
];
const CLIENT_INFO = Object.freeze({ name: "ActSpace", version: "1.0.0", vendor: "ActSpace" });

function mailboxSettings(c: SourceRuntimeAccount["config"]) {
  if (c.authType === "oauth" || c.oauth || c.accessToken) throw new Error("第一版不支持 OAuth，请使用支持 IMAP 的邮箱及密码或授权码。");
  if (typeof c.email !== "string" || !/^[^\s@<>]+@[^\s@<>]+$/.test(c.email) || typeof c.imapHost !== "string" || !c.imapHost || typeof c.smtpHost !== "string" || !c.smtpHost) throw new Error("请填写邮箱、IMAP/SMTP 服务器和密码或授权码。");
  for (const key of ["imapPort", "smtpPort"]) if (c[key] !== undefined && (typeof c[key] !== "number" || !Number.isInteger(c[key]) || c[key] < 1 || c[key] > 65535)) throw new Error("服务器端口应为 1 到 65535 的整数。");
  return { email: c.email, imapHost: c.imapHost, smtpHost: c.smtpHost, imapPort: Number(c.imapPort ?? 993), smtpPort: Number(c.smtpPort ?? 465), imapSecure: c.imapSecure !== false, smtpSecure: c.smtpSecure !== false };
}
function settings(account: SourceRuntimeAccount) {
  const mailbox = mailboxSettings(account.config);
  if (!account.secret) throw new Error("请填写邮箱密码或授权码。");
  return { ...mailbox, password: account.secret };
}
const whitelistMessage = "发信人白名单必填，请至少填写一个完整邮箱地址。";
export function validWhitelist(filter: SourceTestInput["filter"]): boolean {
  return Array.isArray(filter.senders) && filter.senders.length > 0 && filter.senders.every(s => typeof s === "string" && /^[^\s@<>]+@[^\s@<>]+$/.test(s));
}
export function imapOptions(account: SourceRuntimeAccount) {
  const c = settings(account);
  return { host: c.imapHost, port: c.imapPort, secure: c.imapSecure, doSTARTTLS: c.imapSecure ? undefined : true, auth: { user: c.email, pass: c.password }, clientInfo: CLIENT_INFO, logger: false as const, missingIdleCommand: "NOOP" as const, maxIdleTime: 60_000, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 90_000 };
}
function smtpOptions(account: SourceRuntimeAccount) {
  const c = settings(account);
  return { host: c.smtpHost, port: c.smtpPort, secure: c.smtpSecure, requireTLS: !c.smtpSecure, auth: { user: c.email, pass: c.password }, logger: false as const, debug: false as const, connectionTimeout: 20_000, socketTimeout: 60_000 };
}
type SmtpTransport = ReturnType<typeof nodemailer.createTransport>;
export type EmailDependencies = { imap: (account: SourceRuntimeAccount) => ImapFlow | Promise<ImapFlow>; smtp: (account: SourceRuntimeAccount) => SmtpTransport | Promise<SmtpTransport>; now: () => number };

function textPart(node?: MessageStructureObject, kind = "text/plain"): MessageStructureObject | undefined {
  if (!node || node.disposition?.toLowerCase() === "attachment") return;
  if (node.type.toLowerCase() === kind) return node;
  for (const child of node.childNodes ?? []) { const found = textPart(child, kind); if (found) return found; }
}
function header(headers: Buffer | undefined, key: string): string {
  return headers?.toString("utf8").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/).find(line => line.toLowerCase().startsWith(`${key.toLowerCase()}:`))?.slice(key.length + 1).trim() ?? "";
}

export class EmailSource implements SourcePlugin {
  validateChannel({ config, filter }: Pick<SourceAccount, "config" | "filter">): string | undefined {
    if (!validWhitelist(filter)) return whitelistMessage;
    try { mailboxSettings(config); } catch (error) { return (error as Error).message; }
    return undefined;
  }
  readonly kind = "email";
  readonly configSchema = configSchema;
  readonly registered = true;
  private host?: SourceHost;
  private replies = new Map<string, Promise<"sent" | "gone">>();
  private readonly deps: EmailDependencies;
  constructor(deps: Partial<EmailDependencies> = {}) {
    this.deps = {
      // imapflow, nodemailer and what they pull in are about 2.4 MB of code. They load when a mailbox is first connected, so a Host with no email channel never loads them.
      imap: async a => { const options = imapOptions(a); return new (await import("imapflow")).ImapFlow(options); },
      smtp: async a => { const options = smtpOptions(a); return (await import("nodemailer")).default.createTransport(options); },
      now: () => Date.now(), ...deps,
    };
  }

  async receive(host: SourceHost, account: SourceRuntimeAccount, validity: string, mail: FetchMessageObject, text: () => Promise<string>): Promise<SourceReceiveResult> {
    const sender = mail.envelope?.from?.[0];
    const address = sender?.address?.toLowerCase();
    const at = new Date(mail.internalDate ?? mail.envelope?.date ?? 0);
    if (!address || address === String(account.config.email).toLowerCase() || /^(no[-_.]?reply|mailer-daemon|postmaster)@/i.test(address) || (header(mail.headers, "auto-submitted") && header(mail.headers, "auto-submitted").toLowerCase() !== "no") || /\b(bulk|list|junk)\b/i.test(header(mail.headers, "precedence")) || !Number.isFinite(at.getTime()) || at.getTime() < this.deps.now() - 86_400_000) return "filtered";
    const subscriptions = host.configuration().subscriptions.filter(s => s.account === account.id && validWhitelist(s.filter) && (s.filter.senders as string[]).some(a => a.toLowerCase() === address));
    if (!subscriptions.length) return "filtered";
    const messageId = mail.envelope?.messageId;
    const refs = header(mail.headers, "references").match(/<[^<>\r\n]+>/g) ?? [];
    return host.receive({ id: `email:${account.id}:${validity}:${mail.uid}`, subscriptionIds: subscriptions.map(s => s.id), account: account.id, conversation: refs[0] ?? messageId ?? `${validity}:${mail.uid}`, sender: { id: address, ...(sender?.name ? { name: sender.name } : {}), human: true }, addressed: true, at: at.toISOString(), text: `${mail.envelope?.subject ?? SOURCE_TEXTS.noSubject}\n\n${await text()}`, replyAddress: { to: address, subject: mail.envelope?.subject ?? "", messageId: messageId ?? "", references: refs } });
  }

  async start(host: SourceHost, signal: SourceAbortSignal): Promise<void> {
    this.host = host;
    try { await runAccounts(host, signal, (account, stop) => this.connect(host, account, stop)); }
    finally { this.host = undefined; }
  }

  private async connect(host: SourceHost, account: SourceRuntimeAccount, stop: AbortSignal): Promise<void> {
    const client = await this.deps.imap(account);
    // Nothing is connected yet, and an abort during the load has no listener to close it later.
    if (stop.aborted) return;
    const close = () => client.close();
    stop.addEventListener("abort", close, { once: true });
    // 消费 error，防 EventEmitter 将断线变成未捕获异常；close 会唤醒重连循环。
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    const onError = () => { host.report({ state: "error", accountId: account.id, reason: "邮件连接出错，请检查网络、IMAP 开关和授权码。163/126 若提示 Unsafe Login，请确认服务器支持 IMAP ID。" }); client.close(); disconnected.abort(); };
    client.on("error", onError);
    client.on("close", onClose);
    let timer: ReturnType<typeof setInterval> | undefined;
    let queue = Promise.resolve();
    try {
      await client.connect();
      if (stop.aborted) return;
      const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
      const validity = String(mailbox.uidValidity);
      const key = `cursor:${account.id}:INBOX:${validity}`;
      const saved = await host.state.get(key);
      let cursor = typeof saved === "number" ? saved : 0;
      const poll = async () => {
        if (stop.aborted || disconnected.signal.aborted) return;
        await client.noop();
        const ids = await client.search({ uid: `${cursor + 1}:*`, since: new Date(this.deps.now() - 86_400_000) }, { uid: true });
        for (const uid of (ids || []).filter(id => id > cursor).sort((a, b) => a - b)) {
          if (stop.aborted) return;
          const mail = await client.fetchOne(uid, { uid: true, envelope: true, internalDate: true, bodyStructure: true, headers: ["auto-submitted", "precedence", "references"] }, { uid: true });
          if (mail) await this.receive(host, account, validity, mail, async () => {
            const part = textPart(mail.bodyStructure) ?? textPart(mail.bodyStructure, "text/html");
            if (!part) return SOURCE_TEXTS.unsupported;
            const download = await client.download(String(uid), part.part ?? "1", { uid: true, maxBytes: 256 * 1024 });
            if (!download || !download.content || !download.meta) throw new Error("邮件正文读取失败。");
            const chunks: Buffer[] = [];
            for await (const chunk of download.content) chunks.push(Buffer.from(chunk));
            const body = new TextDecoder(download.meta.charset ?? "utf-8").decode(Buffer.concat(chunks));
            return part.type.toLowerCase() === "text/html" ? htmlToText(body) : body;
          });
          // filtered 和 duplicate 也可推进；receive 抛错则不推进。
          await host.state.set(key, uid);
          cursor = uid;
        }
      };
      const schedule = () => { queue = queue.then(poll).catch(onError); };
      client.on("exists", schedule);
      timer = setInterval(schedule, 60_000);
      try {
        queue = queue.then(poll);
        await queue;
        host.report({ state: "connected", accountId: account.id });
        await waitForAbort(AbortSignal.any([stop, disconnected.signal]));
      } finally { client.removeListener("exists", schedule); }
    } finally {
      clearInterval(timer);
      stop.removeEventListener("abort", close);
      client.close();
      await queue;
      client.removeListener("close", onClose);
      // 保留 error sink：底层 socket 的异步关闭仍可能发 error。
    }
  }

  async test(input: SourceTestInput): Promise<SourceTestResult> {
    if (!validWhitelist(input.filter)) return { ok: false, message: whitelistMessage };
    if (!input.account) return { ok: false, message: "请选择邮箱账号。第一版仅支持密码或授权码，不支持 OAuth。" };
    try { settings(input.account); } catch (error) { return { ok: false, message: (error as Error).message }; }
    const client = await this.deps.imap(input.account);
    const smtp = await this.deps.smtp(input.account);
    client.on("error", () => {});
    try { await client.connect(); await client.mailboxOpen("INBOX", { readOnly: true }); await smtp.verify(); return { ok: true, message: "IMAP 收信和 SMTP 发信连接正常。" }; }
    catch { return { ok: false, message: "邮箱验证失败。请开启 IMAP/SMTP，核对服务器、端口和授权码；163/126 需支持 IMAP ID。仅支持密码或授权码，不支持 OAuth。" }; }
    finally { client.close(); smtp.close(); }
  }

  send(reply: OutboundReply): Promise<"sent" | "gone"> {
    const existing = this.replies.get(reply.replyId);
    if (existing) return existing;
    const pending = this.sendOnce(reply).finally(() => this.replies.delete(reply.replyId));
    this.replies.set(reply.replyId, pending);
    return pending;
  }
  private async sendOnce(reply: OutboundReply): Promise<"sent" | "gone"> {
    const raw = reply.replyAddress;
    const address = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Readonly<Record<string, import("@actspace/shared").SpaceJsonValue>> : undefined;
    if (!reply.account || !address || typeof address !== "object" || Array.isArray(address) || typeof address.to !== "string" || !/^[^\s@<>]+@[^\s@<>]+$/.test(address.to)) return "gone";
    const host = this.host;
    if (!host) throw new Error("邮件来源尚未启动，请稍后重试。");
    const key = `reply:${reply.account.id}:${reply.replyId}`;
    if (await host.state.get(key) === "sent") return "sent";
    const smtp = await this.deps.smtp(reply.account);
    const messageId = `<actspace.${createHash("sha256").update(`${reply.account.id}:${reply.replyId}`).digest("hex")}@${settings(reply.account).email.split("@")[1]}>`;
    try {
      const result = await smtp.sendMail({ from: settings(reply.account).email, to: address.to, subject: `Re: ${String(address.subject ?? "").replace(/^Re:\s*/i, "")}`, text: reply.text, messageId, ...(typeof address.messageId === "string" && address.messageId ? { inReplyTo: address.messageId } : {}), references: [...(Array.isArray(address.references) ? address.references.filter((v): v is string => typeof v === "string") : []), ...(typeof address.messageId === "string" && address.messageId ? [address.messageId] : [])], headers: { "Auto-Submitted": "auto-replied" } });
      if (!result.accepted?.length) throw new Error("SMTP 未接受收件人，请检查邮箱地址及发送权限。");
      await host.state.set(key, "sent");
      return "sent";
    } finally { smtp.close(); }
  }
}
export type EmailSourceService = EmailSource;
export function createEmailSource(): EmailSource { return new EmailSource(); }

/** Plain text of an HTML mail body for the Agent. Strips until nothing changes, so nested pieces like `<scr<script>ipt>` cannot leave a tag behind. */
export function htmlToText(html: string): string {
  const stripAll = (text: string, pattern: RegExp, replacement: string): string => {
    let previous: string;
    do { previous = text; text = text.replace(pattern, replacement); } while (text !== previous);
    return text;
  };
  let text = stripAll(html, /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  text = text.replace(/<br\s*\/?\s*>|<\/(p|div|li)>/gi, "\n");
  text = stripAll(text, /<[^>]*>/g, "");
  // Any `<` left is a lone bracket from the text, never a tag; decode entities last so `&lt;` stays text.
  text = text.replace(/</g, "");
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, key: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[key] ?? "");
}
