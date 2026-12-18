import { createHash } from "node:crypto";
import type {
  ExternalEvent,
  OutboundReply,
  SourceAbortSignal,
  SourceAccount,
  SourceConfigSchema,
  SourceHost,
  SourcePlugin,
  SourceRuntimeAccount,
  SourceRuntimeSubscription,
  SourceTestInput,
  SourceTestResult,
} from "@actspace/shared";

export const configSchema: SourceConfigSchema = {
  account: [
    { key: "login", label: "GitHub 用户名", type: "text", required: true },
    { key: "token", label: "访问令牌", type: "secret", required: true },
  ],
  filter: [
    { key: "repositories", label: "仓库（owner/repo）", type: "list", required: true },
    {
      key: "events",
      label: "事件（pulls、comments、reviews）",
      type: "list",
      required: true,
      default: ["pulls", "comments", "reviews"],
      advanced: true,
    },
    { key: "mentionsOnly", label: "只收 @ 我的", type: "boolean", default: false, advanced: true },
    { key: "senders", label: "限定发送人", type: "list", advanced: true },
    { key: "pollSeconds", label: "轮询秒数（至少 60）", type: "number", default: 60, advanced: true },
  ],
};

type GitHubItem = {
  id: number;
  number?: number;
  title?: string;
  body?: string;
  created_at: string;
  updated_at: string;
  html_url: string;
  issue_url?: string;
  pull_request_url?: string;
  user: { login: string; type?: string };
};
type PageState = { etag?: string; next?: string; query?: string; ids: string[] };
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}
function repositories(sub: SourceRuntimeSubscription): string[] {
  return strings(sub.filter.repositories);
}
function channelProblem(
  { config, filter }: Pick<SourceAccount, "config" | "filter">,
  mode: "input" | "poll" = "input",
): string | undefined {
  if (typeof config.login !== "string" || !config.login.trim()) return "请填写 GitHub 用户名。";
  if (
    !Array.isArray(filter.repositories) || !filter.repositories.length ||
    filter.repositories.some((repo) => typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo))
  ) return "请填写仓库，格式为 owner/repo。";
  if (
    !Array.isArray(filter.events) || !filter.events.length ||
    filter.events.some((kind) => typeof kind !== "string" || !["pulls", "comments", "reviews"].includes(kind))
  ) return "请选择 pulls、comments 或 reviews 事件。";
  // 旧配置可能写入过小的值。运行时继续按至少 60 秒轮询，只在检查和保存时要求改正。
  const seconds = filter.pollSeconds;
  if (mode === "input" && seconds !== undefined && (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 60))
    return "轮询间隔至少为 60 秒。";
  return undefined;
}
function validate(input: SourceTestInput, mode: "input" | "poll" = "input"): void {
  if (!input.account?.secret) throw new Error("请填写 GitHub 访问令牌。");
  const problem = channelProblem({ config: input.account.config, filter: input.filter }, mode);
  if (problem) throw new Error(problem);
}
export function accepts(
  sub: SourceRuntimeSubscription,
  repo: string,
  kind: string,
  item: GitHubItem,
  login: string,
): boolean {
  if (!repositories(sub).includes(repo) || !strings(sub.filter.events).includes(kind)) return false;
  if (item.user.type === "Bot" || item.user.login.toLowerCase() === login.toLowerCase()) return false;
  if (
    strings(sub.filter.senders).length &&
    !strings(sub.filter.senders).some((s) => s.toLowerCase() === item.user.login.toLowerCase())
  )
    return false;
  if (sub.filter.mentionsOnly === true) {
    const mentions = item.body?.match(/@[a-z\d](?:[a-z\d-]*[a-z\d])?/gi) ?? [];
    if (!mentions.some((mention) => mention.toLowerCase() === `@${login.toLowerCase()}`)) return false;
  }
  return true;
}

export class GitHubSource implements SourcePlugin {
  readonly kind = "github" as const;
  readonly registered = true;
  readonly configSchema = configSchema;
  readonly validateChannel = channelProblem;
  private readonly due = new Map<string, number>();
  private controller?: AbortController;
  private replyChain: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}
  private async api(path: string, account: SourceRuntimeAccount, init?: RequestInit): Promise<Response> {
    const response = await this.request(`https://api.github.com${path}`, {
      ...init,
      signal: this.controller
        ? AbortSignal.any([this.controller.signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${account.secret}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...init?.headers,
      },
    });
    const retryAfter = Number(response.headers.get("retry-after")) || 0;
    const reset =
      response.headers.get("x-ratelimit-remaining") === "0"
        ? Number(response.headers.get("x-ratelimit-reset")) * 1_000
        : 0;
    this.due.set(
      account.id,
      Math.max(
        this.due.get(account.id) ?? 0,
        this.now() + Math.max(60, Number(response.headers.get("x-poll-interval")) || 0, retryAfter) * 1_000,
        reset,
      ),
    );
    if (!response.ok && response.status !== 304 && response.status !== 404)
      throw new Error(
        `GitHub HTTP ${response.status}：请检查令牌有效期、仓库授权和 Pull requests: Read 权限；回复还需 Pull requests: Write（或 Issues: Write）。`,
      );
    return response;
  }
  async test(input: SourceTestInput): Promise<SourceTestResult> {
    try {
      validate(input);
      const account = input.account as SourceRuntimeAccount;
      const user = await this.api("/user", account);
      if (
        !user.ok ||
        ((await user.json()) as { login: string }).login.toLowerCase() !== String(account.config.login).toLowerCase()
      )
        throw new Error("令牌所属账号和用户名不一致，请核对。");
      for (const repo of strings(input.filter.repositories)) {
        const response = await this.api(`/repos/${repo}/pulls?per_page=1`, account);
        if (response.status === 404)
          throw new Error(
            "仓库不存在或令牌没有该仓库权限。fine-grained token 请授权目标仓库并开启 Pull requests: Read；回复需要 Write。",
          );
      }
      return { ok: true, message: "GitHub 账号与仓库读取正常。回复需 Pull requests: Write（或 Issues: Write）。" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
  /** 每次只检查当前仓库的响应页；页内去重状态有界（每页至多 100 个 id）。 */
  async poll(host: SourceHost): Promise<void> {
    const config = host.configuration();
    const active = new Set(config.accounts.map((account) => account.id));
    for (const key of this.due.keys()) if (!active.has(key)) this.due.delete(key);
    for (const account of config.accounts) {
      if ((this.due.get(account.id) ?? 0) > this.now()) continue;
      const subs = config.subscriptions.filter((sub) => sub.account === account.id);
      let interval = Math.max(60, ...subs.map((sub) => Number(sub.filter.pollSeconds) || 60));
      try {
        for (const sub of subs) validate({ account, filter: sub.filter }, "poll");
        for (const repo of new Set(subs.flatMap(repositories))) {
          for (const kind of ["pulls", "comments", "reviews"]) {
            if (!subs.some((sub) => repositories(sub).includes(repo) && strings(sub.filter.events).includes(kind)))
              continue;
            const cursorKey = `cursor:${account.id}:${repo}:${kind}`;
            const cursor = await host.state.get(cursorKey);
            let latest = typeof cursor === "string" ? cursor : "";
            const suffix =
              kind === "pulls"
                ? "pulls?state=all&sort=created&direction=desc"
                : kind === "comments"
                  ? "issues/comments?sort=created&direction=desc"
                  : "pulls/comments?sort=created&direction=desc";
            let path: string | undefined =
              `/repos/${repo}/${suffix}&per_page=100${kind !== "pulls" && latest ? `&since=${encodeURIComponent(latest)}` : ""}`;
            let page = 0;
            const visited = new Set<string>();
            while (path) {
              if (visited.has(path)) throw new Error("GitHub 分页链接循环，请稍后重试。");
              visited.add(path);
              const key = `page:${account.id}:${repo}:${kind}:${++page}`;
              const raw = await host.state.get(key);
              const saved =
                raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as unknown as PageState) : { ids: [] };
              const response = await this.api(path, account, {
                headers: saved.etag && saved.query === path ? { "If-None-Match": saved.etag } : {},
              });
              interval = Math.max(interval, Number(response.headers.get("x-poll-interval")) || 60);
              if (response.status === 404)
                throw new Error(`仓库 ${repo} 不存在或未授权，请给令牌授权仓库及 Pull requests: Read。`);
              if (response.status === 304) {
                path = saved.next;
                continue;
              }
              const items = (await response.json()) as GitHubItem[];
              const ids: string[] = [];
              for (const item of items) {
                const timestamp = kind === "pulls" ? item.created_at : item.updated_at;
                if (timestamp > latest) latest = timestamp;
                const id = `github:${repo}:${kind}:${item.id}:${timestamp}`;
                ids.push(id);
                if (
                  saved.ids?.includes(id) ||
                  (kind === "pulls" && typeof cursor === "string" && item.created_at <= cursor)
                )
                  continue;
                if (!subs.some((sub) => accepts(sub, repo, kind, item, String(account.config.login)))) continue;
                let number = item.number;
                if (kind !== "pulls") {
                  const match = (item.pull_request_url ?? item.issue_url)?.match(/\/(\d+)$/);
                  if (!match) continue;
                  number = Number(match[1]);
                  if (kind === "comments") {
                    const issue = await this.api(`/repos/${repo}/issues/${number}`, account);
                    if (issue.status === 404 || !((await issue.json()) as { pull_request?: unknown }).pull_request)
                      continue;
                  }
                }
                const event: ExternalEvent = {
                  id,
                  subscriptionIds: subs
                    .filter((sub) => accepts(sub, repo, kind, item, String(account.config.login)))
                    .map((sub) => sub.id),
                  account: account.id,
                  conversation: `${repo}#${number}`,
                  sender: { id: item.user.login, human: true },
                  addressed: true,
                  at: kind === "pulls" ? item.created_at : item.updated_at,
                  text: [item.title, item.body].filter(Boolean).join("\n"),
                  url: item.html_url,
                  replyAddress: { repository: repo, number: number ?? 0 },
                };
                await host.receive(event);
              }
              const nextLink = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
              let next: string | undefined;
              if (nextLink) {
                const url = new URL(nextLink);
                if (url.origin !== "https://api.github.com" || !url.pathname.startsWith(`/repos/${repo}/`))
                  throw new Error("GitHub 返回无效分页地址。");
                next = `${url.pathname}${url.search}`;
              }
              // Commit ETag only after all receive calls succeed: retries cannot skip unpersisted events.
              await host.state.set(key, {
                ids,
                query: path,
                ...(response.headers.get("etag") ? { etag: response.headers.get("etag") as string } : {}),
                ...(next ? { next } : {}),
              });
              path =
                kind === "pulls" && typeof cursor === "string" && items.some((item) => item.created_at <= cursor)
                  ? undefined
                  : next;
            }
            if (latest) await host.state.set(cursorKey, latest);
          }
        }
        host.report({ state: "connected", accountId: account.id });
      } catch (error) {
        if (!this.controller?.signal.aborted)
          host.report({ state: "error", accountId: account.id, reason: error instanceof Error ? error.message : String(error) });
      }
      this.due.set(account.id, Math.max(this.due.get(account.id) ?? 0, this.now() + interval * 1_000));
    }
  }
  async start(host: SourceHost, signal: SourceAbortSignal): Promise<void> {
    if (signal.aborted) return;
    this.controller = new AbortController();
    let chain = Promise.resolve();
    const poll = () => {
      chain = chain.then(() => (signal.aborted ? undefined : this.poll(host)));
    };
    const unsubscribe = host.onConfigurationChange(() => {
      this.due.clear();
      poll();
    });
    const timer = setInterval(poll, 30_000);
    poll();
    await new Promise<void>((resolve) => {
      const stop = () => {
        this.controller?.abort();
        clearInterval(timer);
        unsubscribe();
        signal.removeEventListener("abort", stop);
        resolve();
      };
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    await chain;
    this.controller = undefined;
    host.report({ state: "stopped" });
  }
  send(reply: OutboundReply): Promise<"sent" | "gone"> {
    const result = this.replyChain.then(() => this.sendOnce(reply));
    this.replyChain = result.catch(() => {});
    return result;
  }
  private async sendOnce(reply: OutboundReply): Promise<"sent" | "gone"> {
    if (!reply.account?.secret) throw new Error("GitHub 回复缺少访问令牌，请重新保存账号。");
    const raw = reply.replyAddress;
    const address =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Readonly<Record<string, import("@actspace/shared").SpaceJsonValue>>)
        : undefined;
    if (
      !address ||
      typeof address !== "object" ||
      Array.isArray(address) ||
      typeof address.repository !== "string" ||
      !/^[\w.-]+\/[\w.-]+$/.test(address.repository) ||
      typeof address.number !== "number" ||
      !Number.isSafeInteger(address.number) ||
      address.number < 1
    )
      throw new Error("GitHub 回复地址无效。");
    const path = `/repos/${address.repository}/issues/${address.number}/comments`;
    const marker = `<!-- actspace-reply:${createHash("sha256").update(reply.replyId).digest("hex")} -->`;
    for (let page = 1; ; page++) {
      const response = await this.api(`${path}?per_page=100&page=${page}`, reply.account);
      if (response.status === 404) return "gone";
      const comments = (await response.json()) as { body?: string }[];
      if (comments.some((comment) => comment.body?.includes(marker))) return "sent";
      if (!response.headers.get("link")?.includes('rel="next"')) break;
    }
    const response = await this.api(path, reply.account, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: `${reply.text}\n\n${marker}` }),
    });
    return response.status === 404 ? "gone" : "sent";
  }
}
export type GitHubSourceService = GitHubSource;
export function createGitHubSource(): GitHubSource {
  return new GitHubSource();
}
