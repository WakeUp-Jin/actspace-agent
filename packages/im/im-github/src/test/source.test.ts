import { createHash } from "node:crypto";
import type {
  ExternalEvent,
  SourceHost,
  SourceRuntimeAccount,
  SourceRuntimeSubscription,
  SpaceJsonValue,
} from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { GitHubSource } from "../service.js";

const account: SourceRuntimeAccount = { id: "a", name: "test", config: { login: "me" }, secret: "test-credential" };
const sub: SourceRuntimeSubscription = {
  id: "s",
  spaceId: "space",
  name: "test",
  account: "a",
  filter: { repositories: ["owner/repo"], events: ["pulls"] },
  replyAllowed: true,
};
const item = {
  id: 1,
  number: 7,
  body: "hello @me",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
  html_url: "https://github.com/owner/repo/pull/7",
  user: { login: "someone" },
};
function fixture(subscriptions = [sub]) {
  const state = new Map<string, SpaceJsonValue>();
  const events: ExternalEvent[] = [];
  const host: SourceHost = {
    configuration: () => ({ accounts: [account], subscriptions }),
    state: {
      get: async (key) => state.get(key),
      set: async (key, value) => {
        state.set(key, value);
      },
      delete: async (key) => {
        state.delete(key);
      },
    },
    receive: vi.fn(async (event) => {
      events.push(event);
      return "stored" as const;
    }),
    report: vi.fn(),
    onConfigurationChange: vi.fn(() => vi.fn()),
  };
  return { host, events, state };
}
describe("GitHub source", () => {
  it("rejects invalid channel fields before testing credentials or saving, including intervals under 60", async () => {
    const request = vi.fn();
    const source = new GitHubSource(request as typeof fetch);
    const fields = { config: account.config, filter: sub.filter };
    expect(source.validateChannel(fields)).toBeUndefined();
    expect(source.validateChannel({ ...fields, filter: { ...sub.filter, pollSeconds: 60 } })).toBeUndefined();
    for (const [patch, hint] of [
      [{ repositories: ["owner"] }, "owner/repo"],
      [{ events: ["typo"] }, "pulls"],
      [{ pollSeconds: 20 }, "60"],
    ] as [Record<string, SpaceJsonValue>, string][]) {
      const filter = { ...sub.filter, ...patch };
      expect(source.validateChannel({ config: account.config, filter })).toContain(hint);
      const result = await source.test({ account, filter });
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining(hint) });
      expect(result.message).not.toContain("Error:");
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("continues polling old channels that saved an interval below the runtime minimum", async () => {
    const { host } = fixture([{ ...sub, filter: { ...sub.filter, pollSeconds: 20 } }]);
    let now = 1;
    const request = vi.fn(async () => new Response("[]"));
    const source = new GitHubSource(request as typeof fetch, () => now);
    await source.poll(host);
    now += 20_000;
    await source.poll(host);
    expect(request).toHaveBeenCalledTimes(1);
    now += 40_000;
    await source.poll(host);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("respects server polling intervals and keeps due times isolated", async () => {
    let now = 0;
    const request = vi.fn(async () => Response.json([], { headers: { "x-poll-interval": "120" } }));
    const one = new GitHubSource(request as typeof fetch, () => now);
    const two = new GitHubSource(request as typeof fetch, () => now);
    const { host } = fixture();
    await one.poll(host);
    await two.poll(host);
    expect(request).toHaveBeenCalledTimes(2);
    now = 60_000;
    await one.poll(host);
    expect(request).toHaveBeenCalledTimes(2);
    now = 120_000;
    await one.poll(host);
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("cancels an in-flight request and releases its timer on abort", async () => {
    const request = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const { host } = fixture();
    const controller = new AbortController();
    const done = new GitHubSource(request as typeof fetch).start(host, controller.signal);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    controller.abort();
    await done;
    expect(host.report).toHaveBeenLastCalledWith({ state: "stopped" });
  });
  it("receives line comments and records their PR reply address", async () => {
    const request = vi.fn(async () =>
      Response.json([
        { ...item, number: undefined, pull_request_url: "https://api.github.com/repos/owner/repo/pulls/7" },
      ]),
    );
    const { host, events } = fixture([{ ...sub, filter: { ...sub.filter, events: ["reviews"] } }]);
    await new GitHubSource(request as typeof fetch).poll(host);
    expect(events[0]?.replyAddress).toEqual({ repository: "owner/repo", number: 7 });
  });
  it("uses ETag, checks later pages after page-one 304, and deduplicates", async () => {
    let now = 0;
    let round = 0;
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (round && !url.includes("page=2")) {
        expect(((init?.headers ?? {}) as Record<string, string>)["If-None-Match"]).toBe('"one"');
        return new Response(null, { status: 304 });
      }
      return Response.json(
        [
          url.includes("page=2")
            ? { ...item, id: 2, number: 8, created_at: round ? "2026-12-03T00:00:00Z" : item.created_at }
            : item,
        ],
        {
          headers: {
            etag: '"one"',
            ...(!url.includes("page=2")
              ? { link: '<https://api.github.com/repos/owner/repo/pulls?page=2>; rel="next"' }
              : {}),
          },
        },
      );
    });
    const source = new GitHubSource(request as typeof fetch, () => now);
    const { host, events } = fixture();
    await source.poll(host);
    round++;
    now += 60_000;
    await source.poll(host);
    expect(events).toHaveLength(3);
    expect(request).toHaveBeenCalledTimes(4);
  });
  it("routes only matching subscriptions and ignores self, bots and partial mentions", async () => {
    const request = vi.fn(async () =>
      Response.json([
        item,
        { ...item, id: 2, body: "@me-other" },
        { ...item, id: 3, user: { login: "me" } },
        { ...item, id: 4, user: { login: "robot", type: "Bot" } },
      ]),
    );
    const { host, events } = fixture([
      { ...sub, filter: { ...sub.filter, mentionsOnly: true } },
      { ...sub, id: "other", filter: { ...sub.filter, senders: ["else"] } },
    ]);
    await new GitHubSource(request as typeof fetch).poll(host);
    expect(events).toHaveLength(1);
    expect(events[0]?.subscriptionIds).toEqual(["s"]);
  });
  it("does not commit ETag or cursor before receive succeeds", async () => {
    const request = vi.fn(async () => Response.json([item], { headers: { etag: '"one"' } }));
    const { host, events, state } = fixture();
    vi.mocked(host.receive).mockRejectedValueOnce(new Error("disk full"));
    await new GitHubSource(request as typeof fetch).poll(host);
    expect(state.size).toBe(0);
    await new GitHubSource(request as typeof fetch).poll(host);
    expect(events).toHaveLength(1);
  });
  it("uses saved cursors, receives edited PR comments, and excludes issue comments", async () => {
    let now = 0;
    const request = vi.fn(async (url: string) =>
      url.includes("/issues/7")
        ? Response.json({ pull_request: {} })
        : Response.json([
            {
              ...item,
              number: undefined,
              issue_url: "https://api.github.com/repos/owner/repo/issues/7",
              updated_at: now ? "2026-12-03T00:00:00Z" : item.updated_at,
            },
          ]),
    );
    const { host, events } = fixture([{ ...sub, filter: { ...sub.filter, events: ["comments"] } }]);
    const source = new GitHubSource(request as typeof fetch, () => now);
    await source.poll(host);
    now += 60_000;
    await source.poll(host);
    expect(events).toHaveLength(2);
    expect(request.mock.calls.some(([url]) => url.includes("since="))).toBe(true);
    expect(events[0]?.id).not.toBe(events[1]?.id);
  });
  it("checks all reply pages for a hidden idempotency marker and serializes repeated sends", async () => {
    const comments: { body: string }[] = [];
    const request = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        comments.push(JSON.parse(String(init.body)));
        return Response.json({});
      }
      return Response.json(comments);
    });
    const reply = {
      replyId: "r1",
      eventId: "e",
      subscriptionId: "s",
      conversation: "owner/repo#7",
      replyAddress: { repository: "owner/repo", number: 7 },
      account,
      text: "done",
    };
    const source = new GitHubSource(request as typeof fetch);
    expect(await Promise.all([source.send(reply), source.send(reply)])).toEqual(["sent", "sent"]);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.body).toContain(createHash("sha256").update("r1").digest("hex"));
  });
  it("reports actionable token permissions on failed connectivity", async () => {
    const source = new GitHubSource(vi.fn(async () => new Response(null, { status: 403 })) as typeof fetch);
    const result = await source.test({ account, filter: sub.filter });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Pull requests: Read");
  });
});
