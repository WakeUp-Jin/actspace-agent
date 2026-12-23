import { expect, it } from "vitest";
import { createCoreCodecRegistry, createSessionHeader, SessionSurface, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { syntheticSessionEvents } from "@actspace/session-journal/testing";
import { SessionReadModel } from "./durable-session.js";

// 规模测试（perf-memory-conventions.md §8）：把一份会话的事件回放成读模型。冷会话第一次被读、打开会话时建实时投影
// 都走这条路（性能清单 P5）。回放本来就要把每条事件过一遍，所以这里比的是「每条事件、每次工具调用摊到的工作量」
// 在 1k 条和 10k 条事件的会话上一样，数三样：
//   排序时比了多少次      工具状态按开始时间排序。每来一次工具调用就重排的话，已有的全部工具每次都要比一遍；
//   对话复制了几份        每条进对话的事件都从视图复制一份对话的话，已有的全部条目每次都要抄一遍；
//   冻结时看了多少个值    投影注册表拿到一个新状态就把它的每个子项看一遍。工具状态是一个数组，每次工具调用、
//                         每次工具结果都交一个新数组的话，已有的全部工具视图每次都要看一遍。
// 这三样一旦跟着「已有多少次工具调用」涨，总量就是平方级的。只计数，不计时。

const registry = createCoreCodecRegistry();
const header = createSessionHeader({ sessionId: "replay-scale", createdAt: "2026-11-07T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });

function counted<T>(run: () => T): { readonly result: T; readonly comparisons: number; readonly surfaceCopies: number; readonly frozenChecks: number } {
  const compare = String.prototype.localeCompare;
  const isFrozen = Object.isFrozen;
  const fromView = SessionSurface.fromView;
  let comparisons = 0;
  let surfaceCopies = 0;
  let frozenChecks = 0;
  // 不用 vi.spyOn：它把每次调用的参数都记下来，回放变回平方级时 10k 条事件上有几百万次调用。
  String.prototype.localeCompare = function counting(this: string, ...args: Parameters<typeof compare>) { comparisons += 1; return compare.apply(this, args); };
  Object.isFrozen = (value: unknown) => { frozenChecks += 1; return isFrozen(value); };
  SessionSurface.fromView = view => { surfaceCopies += 1; return fromView.call(SessionSurface, view); };
  try {
    const result = run();
    return { result, comparisons, surfaceCopies, frozenChecks };
  } finally {
    String.prototype.localeCompare = compare;
    Object.isFrozen = isFrozen;
    SessionSurface.fromView = fromView;
  }
}

function replay(events: readonly SessionEventEnvelopeV1[]) {
  const toolCalls = events.filter(event => event.type === "tool/call").length;
  const { result, ...counts } = counted(() => new SessionReadModel(header, registry).replay(events));
  return { ...counts, events: events.length, toolCalls, tools: result.snapshot().tools.length };
}

/** 一次排序最多比这么多次：n 个元素不超过 n⌈log₂n⌉ 次比较，每次比较先比开始时间、相同再比调用 id。 */
const oneSort = (items: number) => 2 * items * Math.ceil(Math.log2(items));

it("replaying the read model does the same work per event and per tool call for 1k and 10k event sessions", () => {
  const small = replay(syntheticSessionEvents(1_000));
  const large = replay(syntheticSessionEvents(10_000));
  expect(small.tools).toBe(small.toolCalls);
  expect(large.tools).toBe(large.toolCalls);
  expect(large.toolCalls).toBeGreaterThan(small.toolCalls * 9);

  // 工具状态整个回放只排一次序。每次工具调用排一次的话：1k 约 3 万次比较，10k 约 275 万次。
  expect(small.comparisons).toBeLessThanOrEqual(oneSort(small.toolCalls));
  expect(large.comparisons).toBeLessThanOrEqual(oneSort(large.toolCalls));

  // 对话整个回放只从视图复制一份。每条进对话的事件复制一份的话：1k 是 332 份，10k 是 3,321 份。
  expect(small.surfaceCopies).toBe(1);
  expect(large.surfaceCopies).toBe(1);

  // 冻结时看的值：每条事件摊到的个数不随会话变长（两种规模都是 12 个上下，留 5% 给两份会话里事件种类比例的差别）。
  // 每条工具事件都交一个新数组的话：1k 每条事件摊到 41 个，10k 摊到 283 个。
  const perEvent = (run: typeof small) => run.frozenChecks / run.events;
  expect(perEvent(large)).toBeLessThanOrEqual(perEvent(small) * 1.05);
});

it("more tool calls per turn do not change the work per tool call", () => {
  // 每轮 30 次工具调用：同样 10k 条事件，工具调用是上一条用例的 2.7 倍，对话里的条目也多。
  const small = replay(syntheticSessionEvents(1_000, { toolCallsPerTurn: 30 }));
  const large = replay(syntheticSessionEvents(10_000, { toolCallsPerTurn: 30 }));
  expect(large.toolCalls).toBeGreaterThan(4_000);
  expect(small.comparisons).toBeLessThanOrEqual(oneSort(small.toolCalls));
  expect(large.comparisons).toBeLessThanOrEqual(oneSort(large.toolCalls));
  expect(small.surfaceCopies).toBe(1);
  expect(large.surfaceCopies).toBe(1);
  expect(large.frozenChecks / large.events).toBeLessThanOrEqual(small.frozenChecks / small.events * 1.05);
});
