import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { HOST_LIMITS } from "@actspace/shared/host-protocol";
import { DEFAULT_SPEECH_SETTINGS } from "@actspace/shared";
import { SpeechDelivery } from "../speech.js";
const owner = (connectionId: string) => ({ connectionId, deviceId: "d", onClose: vi.fn(), afterReply: vi.fn() });
function setup() {
  const publish = vi.fn();
  const delivery = new SpeechDelivery(
    { publish, add: vi.fn() },
    { settings: () => DEFAULT_SPEECH_SETTINGS, resolveCredential: () => undefined, subscribeSettings: () => () => {} },
  );
  const a = owner("a"),
    b = owner("b"),
    closed = vi.fn();
  delivery.claim(a, closed);
  return { delivery, a, b, publish, closed };
}
it("only the initiating connection can access and acknowledge the queued clip", async () => {
  const { delivery, a, b, publish } = setup();
  const data = Buffer.alloc(HOST_LIMITS.chunkBytes + 2, 65);
  const result = delivery.play(data, new AbortController().signal);
  const [{ kind, payload }, id] = publish.mock.calls[0];
  expect(kind).toBe("speechReady");
  expect(id).toBe("a");
  expect(payload.sha256).toBe(createHash("sha256").update(data).digest("hex"));
  const range = { clipId: payload.clipId, offset: HOST_LIMITS.chunkBytes, length: 2 };
  expect(() => delivery.read(range, b)).toThrow(/Unknown/);
  expect(() => delivery.read({ ...range, length: HOST_LIMITS.chunkBytes + 1 }, a)).toThrow(/range/);
  expect(delivery.read(range, a)).toEqual({
    size: data.length,
    data: "QUE=",
    sha256: createHash("sha256").update("AA").digest("hex"),
  });
  expect(() => delivery.finish({ clipId: range.clipId, outcome: "played" }, b)).toThrow(/Unknown/);
  delivery.finish({ clipId: range.clipId, outcome: "played" }, a);
  await result;
  expect(() => delivery.read(range, a)).toThrow(/Unknown/);
});
it("reclaims bytes on playback failure, cancellation, disconnect and timeout", async () => {
  const { delivery, a, b, closed, publish } = setup();
  const signal = new AbortController();
  const play = () => delivery.play(Buffer.from("audio"), signal.signal);
  const first = play();
  delivery.finish({ clipId: publish.mock.lastCall![0].payload.clipId, outcome: "failed" }, a);
  await expect(first).rejects.toMatchObject({ code: "playback" });
  const second = play();
  a.onClose.mock.calls[0][0]();
  await second;
  expect(closed).toHaveBeenCalledOnce();
  delivery.claim(b, closed);
  const third = play();
  signal.abort();
  await expect(third).rejects.toMatchObject({ name: "AbortError" });
  vi.useFakeTimers();
  try {
    const timeout = expect(delivery.play(Buffer.from("mp3"), new AbortController().signal)).rejects.toMatchObject({
      code: "playback",
    });
    await vi.advanceTimersByTimeAsync(300001);
    await timeout;
  } finally {
    vi.useRealTimers();
  }
});
