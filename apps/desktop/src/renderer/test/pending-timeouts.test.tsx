import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearTimeout as nodeClearTimeout, setTimeout as nodeSetTimeout } from "node:timers";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../components/ui/HoverCard";
import { cancelPendingTimeoutsWhenDone } from "./helpers/pending-timeouts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("cancelPendingTimeoutsWhenDone", () => {
  // 这一组测的是 Node 的计时器（回调里的 this 是计时器本身，promisify 有专门的实现），所以直接从 node:timers 拿。
  // 全局的 setTimeout 不一定是它：renderer 跑在 vmForks 池里，全局的是 jsdom 的，没有这两样。
  const host = { setTimeout: nodeSetTimeout, clearTimeout: nodeClearTimeout };
  const late = vi.fn();

  describe("一组用例", () => {
    cancelPendingTimeoutsWhenDone(host);

    it("到期的计时器照常触发，参数和 this 原样传给回调", async () => {
      const fired = vi.fn();
      const id = host.setTimeout(fired, 0, "a", 1);
      await sleep(20);
      expect(fired).toHaveBeenCalledExactlyOnceWith("a", 1);
      expect(fired.mock.contexts[0]).toBe(id);
    });

    it("用例自己取消的计时器不触发", async () => {
      const cancelled = vi.fn();
      host.clearTimeout(host.setTimeout(cancelled, 0));
      await sleep(20);
      expect(cancelled).not.toHaveBeenCalled();
    });

    it("promisify 过的 setTimeout 还能用", async () => {
      await expect(promisify(host.setTimeout)(0, "done")).resolves.toBe("done");
    });

    it("这一组结束时还没到期的计时器留给收尾", () => {
      host.setTimeout(late, 40);
    });
  });

  it("那一组跑完之后，没到期的计时器不再触发", async () => {
    await sleep(80);
    expect(late).not.toHaveBeenCalled();
  });
});

describe("这一组结束时假计时器还开着", () => {
  const late = vi.fn();

  describe("一组用例", () => {
    cancelPendingTimeoutsWhenDone();

    it("先排一个真计时器，再打开假计时器", () => {
      setTimeout(late, 40);
      vi.useFakeTimers();
    });
  });

  it("真计时器照样被取消", async () => {
    vi.useRealTimers();
    await sleep(80);
    expect(late).not.toHaveBeenCalled();
  });
});

// setup 里那一行要防的真实情形：鼠标点一下触发器，Radix 排了两个打开计时器，卸载时只清掉后一个，
// 漏掉的那个 100 毫秒后照样调用 onOpenChange。去掉下面的 cancelPendingTimeoutsWhenDone()，第二条用例会失败。
describe("点开 HoverCard 之后卸载", () => {
  const onOpenChange = vi.fn();

  describe("一组用例", () => {
    cancelPendingTimeoutsWhenDone();

    it("卸载时打开请求还没来", async () => {
      const view = render(
        <HoverCard open={false} openDelay={100} onOpenChange={onOpenChange}>
          <HoverCardTrigger asChild><button type="button">胶囊</button></HoverCardTrigger>
          <HoverCardContent>卡片</HoverCardContent>
        </HoverCard>,
      );
      await userEvent.click(screen.getByRole("button", { name: "胶囊" }));
      view.unmount();
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  });

  it("那一组跑完之后，漏掉的计时器不再触发", async () => {
    await sleep(150);
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
