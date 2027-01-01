/** Chromium lays out offscreen turns lazily. jsdom cannot reproduce scroll anchoring. */
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// The mock session has 40 turns; only the last 20 are mounted until the reader scrolls up (conversation/mounted-turns.ts).
const MOUNTED_TURNS = 20;
const LOADED_TURNS = 40;

const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1400, height: 812 } });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mock=long-session`);
  const viewport = page.getByLabel("会话消息", { exact: true });
  const turns = viewport.locator("[data-conversation-turn-id]");
  await turns.nth(MOUNTED_TURNS - 1).waitFor({ state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  const measure = () => viewport.evaluate(async (el) => {
    // Wait through layout and the ResizeObserver delivery after each wheel input.
    for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
    return { height: el.scrollHeight, gap: el.scrollHeight - el.scrollTop - el.clientHeight, top: el.scrollTop };
  });
  const toBottom = page.getByRole("button", { name: "滚动到底部" });
  const box = await viewport.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const start = await measure();
  assert.ok(start.gap <= 1, "session should open at the bottom");
  assert.equal(await turns.count(), MOUNTED_TURNS, "a long session should open with only its last turns mounted");
  let previous = start;
  // The first layout of offscreen turns rounds fractional heights. Leave one extra
  // notch so all 48 return steps have room to travel the full 50px before clamping.
  const notch = 50, steps = 48;
  const wheelStep = async (direction, step) => {
    const delta = direction * notch;
    await page.mouse.wheel(0, delta);
    const current = await measure();
    const moved = previous.gap - current.gap;
    assert.ok(Math.abs(moved - delta) <= 2, `${delta}px wheel #${step} moved content by ${moved}px (gap ${previous.gap} -> ${current.gap})`);
    previous = current;
  };
  for (let step = 1; step <= steps; step++) await wheelStep(-1, step);
  assert.notEqual(previous.height, start.height, "must exercise first layout of offscreen turns");
  assert.ok(Math.abs(previous.gap - steps * notch) <= 4, `outbound scroll left a gap of ${previous.gap}px`);
  await toBottom.waitFor();
  await wheelStep(-1, steps + 1);
  for (let step = 1; step <= steps; step++) await wheelStep(1, step);
  const remaining = previous.gap;
  assert.ok(Math.abs(remaining - notch) <= 4, `expected one notch left, got ${remaining}px`);
  await page.mouse.wheel(0, notch);
  previous = await measure();
  assert.equal(previous.gap, Math.max(0, remaining - notch), `last wheel should stop at the bottom or travel exactly ${notch}px (gap ${remaining} -> ${previous.gap})`);
  assert.ok(previous.gap <= 4, `round trip left a gap of ${previous.gap}px`);
  console.log(`Scroll round trip: last ${notch}px wheel, gap ${remaining} -> ${previous.gap}px`);
  await page.mouse.wheel(0, -800);
  await toBottom.click();
  assert.ok((await measure()).gap <= 1, "explicit jump should restore bottom follow");
  await toBottom.waitFor({ state: "hidden" });

  // Entry animations are gone from the conversation once they have played. One that still applied after finishing would
  // keep its element on a compositor layer of its own, where text is antialiased differently from the rest.
  // The pinned prompt sits next to the scroll container, so the check starts from their common parent.
  await page.getByTestId("pinned-turn-prompt").waitFor();
  const retained = await viewport.evaluate(async (el) => {
    const pane = el.parentElement;
    // Let the ones that are still playing finish first. Spinners and other endless animations are not entry animations.
    await Promise.all(pane.getAnimations({ subtree: true })
      .filter((animation) => animation.playState === "running" && Number.isFinite(animation.effect.getComputedTiming().endTime))
      .map((animation) => animation.finished.catch(() => {})));
    return pane.getAnimations({ subtree: true })
      .filter((animation) => animation.playState === "finished")
      .map((animation) => `${animation.animationName} on ${animation.effect.target.getAttribute("class")}`);
  });
  assert.deepEqual(retained, [], "no finished animation should still apply to the conversation");

  // A turn above the viewport changes height while the top edge of the viewport cuts through a prompt card.
  // The card played a rise-in when the session opened. Had that left a transform on the row, Chromium could not anchor
  // to the content inside it, and the card would move with the turn above.
  const cardTop = (change) => viewport.evaluate(async (el, change) => {
    const frame = () => new Promise(requestAnimationFrame);
    const sections = [...el.querySelectorAll("section.message-turn")];
    const card = sections.at(-4).querySelector(".turn-prompt-card");
    const offset = () => card.getBoundingClientRect().top - el.getBoundingClientRect().top;
    if (change === "aim") el.scrollTop += offset() + card.getBoundingClientRect().height / 2;
    else sections[0].style.marginTop = change;
    for (let wait = 0; wait < 4; wait++) await frame();
    return { top: offset(), height: card.getBoundingClientRect().height };
  }, change);
  const aimed = await cardTop("aim");
  assert.ok(aimed.top < 0 && aimed.top + aimed.height > 0, "the viewport's top edge should cut through the prompt card");
  await toBottom.waitFor();
  const grown = await cardTop("100px");
  assert.ok(Math.abs(grown.top - aimed.top) <= 1, `a turn growing above moved the prompt card by ${grown.top - aimed.top}px`);
  const restored = await cardTop("");
  assert.ok(Math.abs(restored.top - aimed.top) <= 1, `a turn shrinking above moved the prompt card by ${restored.top - aimed.top}px`);
  await toBottom.click();
  await toBottom.waitFor({ state: "hidden" });

  // All the way to the top: earlier turns are mounted a few at a time, and every notch still moves the content by exactly the wheel distance.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  previous = await measure();
  let mounted = await turns.count();
  assert.equal(mounted, MOUNTED_TURNS);
  let mountedBack = 0;
  for (let step = 0; previous.top > 0; step++) {
    assert.ok(step < 400, "scrolling up should reach the top of the loaded turns");
    await page.mouse.wheel(0, -120);
    const current = await measure();
    const moved = previous.gap - current.gap;
    const count = await turns.count();
    // The last notch stops at the top.
    if (current.top > 0) assert.ok(Math.abs(moved + 120) <= 2, `120px wheel moved content by ${moved}px (${mounted} -> ${count} turns mounted)`);
    else assert.ok(moved <= 0 && moved >= -122, `the last 120px wheel moved content by ${moved}px`);
    assert.ok(count >= mounted, "scrolling up must not unmount turns");
    if (count > mounted) mountedBack++;
    mounted = count;
    previous = current;
  }
  assert.equal(mounted, LOADED_TURNS, "every loaded turn should be mounted at the top");
  assert.ok(mountedBack >= 2, "earlier turns should come back in more than one step");
  await toBottom.click();
  assert.ok((await measure()).gap <= 1, "explicit jump should restore bottom follow from the top");
  assert.equal(await turns.count(), MOUNTED_TURNS, "going back to the bottom should leave only the last turns mounted");
  await toBottom.waitFor({ state: "hidden" });

  // A block of the last reply renders shorter (a formula replacing its source text): Chromium pulls scrollTop back to
  // the new bottom and queues the scroll event for the next frame. The reply grows again before that event is handled.
  // Nobody scrolled, so the view has to keep following. The sizes are the measured ones: 25px shorter, then 74px longer.
  const followed = await viewport.evaluate(async (el) => {
    const frame = () => new Promise(requestAnimationFrame);
    // A task posted from a frame callback runs after that frame's layout and ResizeObserver delivery, before the next frame.
    const afterFrame = () => new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => resolve();
      port2.postMessage(null);
    });
    const settle = async () => { for (let wait = 0; wait < 4; wait++) await frame(); };
    const gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const last = [...el.querySelectorAll("section.message-turn")].at(-1);
    last.style.paddingBottom = "60px";
    await settle();
    const before = { gap: gap(), top: el.scrollTop };
    await frame();
    last.style.paddingBottom = "35px";
    await afterFrame();
    const pulledBack = before.top - el.scrollTop;
    last.style.paddingBottom = "109px";
    await settle();
    last.style.paddingBottom = "309px";
    await settle();
    const result = { before: before.gap, pulledBack, gap: gap() };
    last.style.paddingBottom = "";
    await settle();
    return result;
  });
  assert.ok(followed.before <= 1, "the view should be at the bottom before the block renders shorter");
  assert.ok(Math.abs(followed.pulledBack - 25) <= 1, `Chromium should pull the scroll position back by the 25px the content lost, got ${followed.pulledBack}px`);
  assert.ok(followed.gap <= 1, `following stopped after a block rendered shorter: the view is ${followed.gap}px above the bottom`);
  await toBottom.waitFor({ state: "hidden" });

  // Back down with the wheel instead of the button. The turns that were brought back stay mounted while the reader is
  // still scrolling, and go away once a scroll ends at the very bottom.
  const bringBack = async () => {
    // The pointer is where the scroll-to-bottom button was clicked; over the button the wheel scrolls nothing.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let step = 0; (await turns.count()) === MOUNTED_TURNS; step++) {
      assert.ok(step < 40, "scrolling up should bring earlier turns back");
      await page.mouse.wheel(0, -3000);
      await measure();
    }
    return turns.count();
  };
  const wheelToBottom = async (mounted) => {
    let at = await measure();
    for (let step = 0; at.gap > 1; step++) {
      assert.ok(step < 200, "scrolling down should reach the bottom");
      await page.mouse.wheel(0, 600);
      const next = await measure();
      if (next.gap > 1) {
        assert.ok(Math.abs(next.top - at.top - 600) <= 2, `600px wheel moved content by ${next.top - at.top}px`);
        assert.equal(await turns.count(), mounted, "turns must stay mounted while the reader is still scrolling");
      }
      at = next;
    }
  };
  const mountedBecomes = async (count, what) => {
    const reached = page.waitForFunction(
      (expected) => document.querySelectorAll("[data-conversation-turn-id]").length === expected, count, { timeout: 5000 },
    );
    await reached.catch(async () => assert.fail(`${what}: ${await turns.count()} turns are mounted, not ${count}`));
  };
  let brought = await bringBack();
  await wheelToBottom(brought);
  await mountedBecomes(MOUNTED_TURNS, "the turns brought back should go away once a scroll ends at the very bottom");
  assert.ok((await measure()).gap <= 1, "taking the earlier turns away should leave the view at the bottom");
  await toBottom.waitFor({ state: "hidden" });

  // A text selection that reaches into those turns keeps them mounted.
  brought = await bringBack();
  await turns.first().evaluate((turn) => getSelection().selectAllChildren(turn));
  await wheelToBottom(brought);
  await page.waitForTimeout(500);
  assert.equal(await turns.count(), brought, "selected text must not be unmounted");
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.mouse.wheel(0, -120);
  await measure();
  await page.mouse.wheel(0, 120);
  await mountedBecomes(MOUNTED_TURNS, "with the selection gone, the next scroll that ends at the bottom should take the turns away");
  assert.ok((await measure()).gap <= 1, "taking the earlier turns away should leave the view at the bottom");

  // Switching back to the long session: the first commit mounts only the turns that fit the viewport, the rest of the
  // tail follows while the main thread is idle, and every frame on the way is at the bottom.
  await page.getByText("整理 renderer 状态层", { exact: true }).first().click();
  await mountedBecomes(1, "the other session should open");
  await page.evaluate(() => {
    const read = () => {
      const el = document.querySelector('section[aria-label="会话消息"]');
      if (!el) return null;
      return {
        turns: el.querySelectorAll("[data-conversation-turn-id]").length,
        gap: el.scrollHeight - el.scrollTop - el.clientHeight,
        room: el.scrollHeight - el.clientHeight,
      };
    };
    const record = { commits: [], frames: [] };
    window.__sessionSwitch = record;
    new MutationObserver(() => {
      const now = read();
      if (now && now.turns !== record.commits.at(-1)?.turns) record.commits.push(now);
    }).observe(document.body, { childList: true, subtree: true });
    // A task posted from an animation frame runs right after that frame is painted.
    const painted = new MessageChannel();
    painted.port1.onmessage = () => {
      const now = read();
      if (now) record.frames.push(now);
    };
    const tick = () => {
      painted.port2.postMessage(0);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.getByText("排查 Desktop 前端重构遗留问题", { exact: true }).first().click();
  await page.waitForFunction((count) => window.__sessionSwitch.frames.at(-1)?.turns === count, MOUNTED_TURNS, { timeout: 5000 });
  await measure();
  const switched = await page.evaluate(() => window.__sessionSwitch);
  const opened = switched.commits.find((commit) => commit.turns > 1);
  assert.ok(opened, "the long session should open again");
  assert.ok(opened.turns < MOUNTED_TURNS, `the first commit after the switch mounted ${opened.turns} turns`);
  // More than the distance at which the scroll-to-bottom button appears: nothing has to be mounted just to leave room to scroll.
  assert.ok(opened.room > 80, `the turns mounted first overflow the viewport by ${opened.room}px`);
  assert.equal(switched.commits.at(-1).turns, MOUNTED_TURNS, "the rest of the tail should follow");
  for (const frame of switched.frames) {
    assert.ok(frame.gap <= 1, `a frame after the switch was ${frame.gap}px away from the bottom with ${frame.turns} turns mounted`);
  }
} finally {
  await browser?.close();
  await server.close();
}
