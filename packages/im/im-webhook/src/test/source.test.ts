import { createHmac } from "node:crypto";
import { createServer, request } from "node:http";
import type { ExternalEvent, SourceHost, SourceRuntimeSubscription, SpaceJsonValue } from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { renderBody, WebhookSource } from "../service.js";

function fixture() {
  const state = new Map<string, SpaceJsonValue>();
  const events: ExternalEvent[] = [];
  const sub: SourceRuntimeSubscription = {
    id: "s",
    spaceId: "space",
    name: "test",
    filter: { template: "消息：{a.b}" },
    secret: "test-credential",
    replyAllowed: false,
  };
  let subscriptions = [sub];
  let changed: () => void = () => {};
  const host: SourceHost = {
    configuration: () => ({ accounts: [], subscriptions }),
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
    onConfigurationChange: (listener) => {
      changed = listener;
      return () => {};
    },
  };
  return {
    host,
    events,
    sub,
    update: (value: typeof subscriptions) => {
      subscriptions = value;
      changed();
    },
  };
}
async function post(url: string, body: string, headers: Record<string, string> = {}, chunked = false) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": `sha256=${createHmac("sha256", "test-credential").update(body).digest("hex")}`,
          ...headers,
        },
      },
      (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    if (chunked) req.write(body);
    req.end(chunked ? undefined : body);
  });
}
async function running(setup = fixture()) {
  const source = new WebhookSource();
  const controller = new AbortController();
  const done = source.start(setup.host, controller.signal);
  await vi.waitFor(() => expect(source.endpoint("s")).toBeDefined());
  return {
    ...setup,
    source,
    url: source.endpoint("s") as string,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}
describe("webhook source", () => {
  it("reuses the persisted port and path after a new source instance starts", async () => {
    const fixtureState = fixture();
    const first = await running(fixtureState);
    const url = first.url;
    await first.stop();
    const second = await running(fixtureState);
    try {
      expect(second.url).toBe(url);
      expect(await post(url, "{}")).toBe(202);
      await second.source.setPort();
      expect(second.source.endpoint("s")).toBe(url);
    } finally {
      await second.stop();
    }
  });
  it("reports a persisted port conflict without selecting another port", async () => {
    const fixtureState = fixture();
    const first = await running(fixtureState);
    const port = Number(new URL(first.url).port);
    await first.stop();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(port, "127.0.0.1", resolve));
    const source = new WebhookSource();
    const controller = new AbortController();
    const done = source.start(fixtureState.host, controller.signal);
    try {
      await vi.waitFor(() =>
        expect(fixtureState.host.report).toHaveBeenCalledWith(
          expect.objectContaining({ state: "error", reason: expect.stringContaining(`端口 ${port}：端口已被占用`) }),
        ),
      );
      expect(fixtureState.host.report).toHaveBeenCalledWith(
        expect.objectContaining({ reason: expect.stringContaining("在订阅设置里换一个端口") }),
      );
      expect(source.endpoint("s")).toBeUndefined();
      expect(await fixtureState.host.state.get("port")).toBe(port);
    } finally {
      controller.abort();
      await done;
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
  it("accepts a separate manual port setting and persists it across restart", async () => {
    const fixtureState = fixture();
    const setup = await running(fixtureState);
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP port");
    const port = address.port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    try {
      for (const invalid of [0, -1, 65536, 1.5, NaN])
        await expect(setup.source.setPort(invalid)).rejects.toThrow("1 到 65535");
      await setup.source.setPort(port);
      expect(new URL(setup.source.endpoint("s") as string).port).toBe(String(port));
      expect(await post(setup.source.endpoint("s") as string, "{}")).toBe(202);
    } finally {
      await setup.stop();
    }
    const restarted = await running(fixtureState);
    try {
      expect(new URL(restarted.url).port).toBe(String(port));
    } finally {
      await restarted.stop();
    }
  });
  it("isolates ports, generated paths and limiter state between two copies", async () => {
    const first = await running();
    const second = await running();
    try {
      expect(first.url).not.toBe(second.url);
      for (let i = 0; i < 30; i++) await post(first.url, "{}");
      expect(await post(first.url, "{}")).toBe(429);
      expect(await post(second.url, "{}")).toBe(202);
      expect(second.events).toHaveLength(1);
    } finally {
      await first.stop();
      await second.stop();
    }
  });
  it("binds loopback, checks raw-byte signatures, templates JSON and routes explicitly", async () => {
    const setup = await running();
    try {
      expect(new URL(setup.url).hostname).toBe("127.0.0.1");
      const body = '{ "a": { "b": "你好" } }';
      expect(await post(setup.url, body)).toBe(202);
      expect(setup.events[0]).toMatchObject({ subscriptionIds: ["s"], text: "消息：你好" });
      expect(await post(setup.url, body)).toBe(202);
      expect(setup.events[0]?.id).toBe(setup.events[1]?.id);
    } finally {
      await setup.stop();
    }
    expect(setup.source.endpoint("s")).toBeUndefined();
  });
  it("rejects bad/missing signatures, hostile Host, invalid JSON, wrong content type and oversized streaming bodies", async () => {
    const setup = await running();
    try {
      expect(await post(setup.url, "{}", { "X-Hub-Signature-256": "bad" })).toBe(401);
      expect(await post(setup.url, "{}", { "X-Hub-Signature-256": `sha256=${"0".repeat(64)}` })).toBe(401);
      expect(await post(setup.url, "{}", { Host: "evil.example" })).toBe(403);
      expect(await post(setup.url, "not JSON")).toBe(400);
      expect(await post(setup.url, "{}", { "Content-Type": "text/plain" })).toBe(415);
      expect(await post(setup.url, "x".repeat(1_048_577), {}, true)).toBe(413);
      expect(setup.events).toHaveLength(0);
    } finally {
      await setup.stop();
    }
  });
  it("limits each subscription to 30 signed requests per minute", async () => {
    const setup = await running();
    try {
      for (let index = 0; index < 30; index++) expect(await post(setup.url, "{}")).toBe(202);
      expect(await post(setup.url, "{}")).toBe(429);
    } finally {
      await setup.stop();
    }
  });
  it("waits for persistence before acknowledgment and retries after failure", async () => {
    const setup = await running();
    try {
      vi.mocked(setup.host.receive).mockRejectedValueOnce(new Error("disk"));
      expect(await post(setup.url, "{}")).toBe(500);
      expect(await post(setup.url, "{}")).toBe(202);
      expect(setup.events).toHaveLength(1);
    } finally {
      await setup.stop();
    }
  });
  it("applies rotated secrets immediately and closes the port without subscriptions", async () => {
    const setup = await running();
    try {
      setup.update([{ ...setup.sub, secret: "rotated" }]);
      expect(await post(setup.url, "{}")).toBe(401);
      setup.update([]);
      await vi.waitFor(() => expect(setup.source.endpoint("s")).toBeUndefined());
    } finally {
      await setup.stop();
    }
  });
  it("does not read prototype fields, truncates bodies, and requires a secret", async () => {
    expect(renderBody({}, "{constructor.name}")).toBe("");
    expect(renderBody("x".repeat(40_000)).length).toBe(32_001);
    expect((await new WebhookSource().test({ filter: {} })).ok).toBe(false);
  });
});
