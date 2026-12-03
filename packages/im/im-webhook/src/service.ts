import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type {
  SourceAbortSignal,
  SourceConfigSchema,
  SourceHost,
  SourcePlugin,
  SourceRuntimeSubscription,
  SourceTestInput,
  SourceTestResult,
} from "@actspace/shared";

export const configSchema: SourceConfigSchema = {
  account: [],
  filter: [
    {
      key: "secret",
      label: "签名密钥",
      type: "secret",
      required: true,
      generate: true,
      description: "保存时自动生成；发送方用它计算 X-Hub-Signature-256。",
    },
    {
      key: "template",
      label: "正文模板",
      type: "multiline",
      description: "可用 {a.b} 引用 JSON 字段；留空发送整个 JSON。",
    },
  ],
};

export function renderBody(value: unknown, template?: string): string {
  const text = template
    ? template.replace(/\{([\w.-]+)\}/g, (_, path: string) => {
        let current: unknown = value;
        for (const key of path.split(".")) {
          if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) return "";
          current = (current as Record<string, unknown>)[key];
        }
        return typeof current === "string" ? current : (JSON.stringify(current) ?? "");
      })
    : JSON.stringify(value);
  return text.length > 32_000 ? `${text.slice(0, 32_000)}…` : text;
}

export class WebhookSource implements SourcePlugin {
  readonly kind = "webhook" as const;
  readonly registered = true;
  readonly configSchema = configSchema;
  private server?: Server;
  private port?: number;
  private host?: SourceHost;
  private readonly paths = new Map<string, string>();
  private readonly rates = new Map<string, { minute: number; count: number }>();
  private queue: Promise<void> = Promise.resolve();
  endpoint(subscriptionId: string): string | undefined {
    const path = this.paths.get(subscriptionId);
    return this.port && path ? `http://127.0.0.1:${this.port}${path}` : undefined;
  }
  /** 来源级端口设置，不属于账号或订阅过滤条件。留空复用持久化端口。 */
  async setPort(port?: number): Promise<void> {
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
      throw new Error("端口必须是 1 到 65535 的整数。");
    const host = this.host;
    if (!host) throw new Error("Webhook 来源尚未启动，请启动后在订阅设置里换一个端口。");
    const update = this.queue.then(async () => {
      if (port !== undefined) await host.state.set("port", port);
      await this.sync(host);
    });
    this.queue = update.catch((error: unknown) => {
      this.reportError(host, error);
    });
    await update;
  }
  private reportError(host: SourceHost, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    host.report({ state: "error", reason });
    for (const sub of host.configuration().subscriptions)
      host.report({ state: "error", subscriptionId: sub.id, reason });
  }
  async test(input: SourceTestInput): Promise<SourceTestResult> {
    if (!input.secret) return { ok: false, message: "请生成签名密钥，再把密钥交给发送方。" };
    if (input.filter.template !== undefined && typeof input.filter.template !== "string")
      return { ok: false, message: "正文模板必须是文字。" };
    return { ok: true, message: "配置有效；启用后仅监听本机，发送方必须使用 HMAC-SHA256 签名。" };
  }
  private async sync(host: SourceHost): Promise<void> {
    const subscriptions = host.configuration().subscriptions;
    const active = new Set(subscriptions.map((sub) => sub.id));
    for (const id of this.paths.keys())
      if (!active.has(id)) {
        this.paths.delete(id);
        this.rates.delete(id);
      }
    for (const sub of subscriptions) {
      const key = `path:${sub.id}`;
      let path = await host.state.get(key);
      if (typeof path !== "string" || !/^\/webhook\/[a-f0-9]{48}$/.test(path)) {
        path = `/webhook/${randomBytes(24).toString("hex")}`;
        await host.state.set(key, path);
      }
      this.paths.set(sub.id, path as string);
    }
    if (!subscriptions.length) {
      await this.close();
      return;
    }
    const savedPort = await host.state.get("port");
    if (
      savedPort !== undefined &&
      (typeof savedPort !== "number" || !Number.isInteger(savedPort) || savedPort < 1 || savedPort > 65535)
    )
      throw new Error("保存的 webhook 端口无效，请在订阅设置里换一个端口。");
    const requestedPort = typeof savedPort === "number" ? savedPort : 0;
    if (this.server && this.port !== requestedPort) await this.close();
    if (!this.server) await this.listen(host, requestedPort);
    for (const sub of subscriptions) {
      host.report({
        state: sub.secret ? "connected" : "error",
        subscriptionId: sub.id,
        ...(sub.secret ? {} : { reason: "缺少签名密钥，请重新生成后保存。" }),
      });
    }
  }
  private async listen(host: SourceHost, requestedPort: number): Promise<void> {
    const server = createServer((request, response) => {
      void this.handle(host, request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(requestedPort, "127.0.0.1", () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
    } catch (error) {
      await this.close();
      const code = (error as NodeJS.ErrnoException).code;
      throw new Error(
        `无法监听本机 webhook 端口 ${requestedPort || "（首次自动分配）"}${code === "EADDRINUSE" ? "：端口已被占用" : `：${code ?? "监听失败"}`}；请在订阅设置里换一个端口。`,
      );
    }
    server.on("error", () =>
      this.reportError(host, new Error(`本机 webhook 端口 ${this.port} 发生错误，请在订阅设置里换一个端口。`)),
    );
    const address = server.address();
    if (address && typeof address !== "string") {
      this.port = address.port;
      try {
        await host.state.set("port", this.port);
      } catch (error) {
        await this.close();
        throw error;
      }
    }
  }
  private async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.port = undefined;
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
  }
  private async handle(host: SourceHost, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reject = (status: number) => {
      response.writeHead(status, { Connection: "close" });
      response.end();
      request.resume();
    };
    if (request.headers.host !== `127.0.0.1:${this.port}` && request.headers.host !== `localhost:${this.port}`) {
      reject(403);
      return;
    }
    const sub = host.configuration().subscriptions.find((candidate) => this.paths.get(candidate.id) === request.url);
    if (!sub) {
      reject(404);
      return;
    }
    if (request.method !== "POST") {
      reject(405);
      return;
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
      reject(415);
      return;
    }
    if (Number(request.headers["content-length"]) > 1_048_576) {
      reject(413);
      return;
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += buffer.length;
      if (length > 1_048_576) {
        reject(413);
        return;
      }
      chunks.push(buffer);
    }
    const raw = Buffer.concat(chunks);
    const signature = request.headers["x-hub-signature-256"];
    if (!sub.secret || typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
      reject(401);
      return;
    }
    const expected = Buffer.from(`sha256=${createHmac("sha256", sub.secret).update(raw).digest("hex")}`);
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      reject(401);
      return;
    }
    const minute = Math.floor(Date.now() / 60_000);
    const rate = this.rates.get(sub.id);
    if (rate?.minute === minute && rate.count >= 30) {
      reject(429);
      return;
    }
    this.rates.set(sub.id, { minute, count: rate?.minute === minute ? rate.count + 1 : 1 });
    let value: unknown;
    try {
      value = JSON.parse(raw.toString("utf8"));
    } catch {
      reject(400);
      return;
    }
    await this.receive(host, sub, raw, value);
    response.writeHead(202, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ received: true }));
  }
  private async receive(host: SourceHost, sub: SourceRuntimeSubscription, raw: Buffer, value: unknown): Promise<void> {
    await host.receive({
      id: `webhook:${sub.id}:${createHash("sha256").update(raw).digest("hex")}`,
      subscriptionIds: [sub.id],
      conversation: sub.id,
      sender: { id: "webhook", human: false },
      addressed: true,
      at: new Date().toISOString(),
      text: renderBody(value, typeof sub.filter.template === "string" ? sub.filter.template : undefined),
    });
  }
  async start(host: SourceHost, signal: SourceAbortSignal): Promise<void> {
    if (signal.aborted) return;
    this.host = host;
    const sync = () => {
      this.queue = this.queue
        .then(() => (signal.aborted ? undefined : this.sync(host)))
        .catch((error: unknown) => {
          this.reportError(host, error);
        });
    };
    const unsubscribe = host.onConfigurationChange(sync);
    sync();
    await new Promise<void>((resolve) => {
      const stop = () => {
        unsubscribe();
        signal.removeEventListener("abort", stop);
        resolve();
      };
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    await this.queue;
    await this.close();
    this.host = undefined;
    this.paths.clear();
    this.rates.clear();
    host.report({ state: "stopped" });
  }
}
export type WebhookSourceService = WebhookSource;
export function createWebhookSource(): WebhookSource {
  return new WebhookSource();
}
