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
  for (const direction of [-1, 1]) {
    for (let step = 0; step < 48; step++) {
      await page.mouse.wheel(0, direction * 50);
      const current = await measure();
      const moved = previous.gap - current.gap;
      assert.ok(Math.abs(moved - direction * 50) <= 2, `50px wheel moved content by ${moved}px`);
      previous = current;
    }
    if (direction < 0) {
      assert.notEqual(previous.height, start.height, "must exercise first layout of offscreen turns");
      await toBottom.waitFor();
    }
  }
  assert.ok(previous.gap <= 4, `round trip left a gap of ${previous.gap}px`);
  await page.mouse.wheel(0, -800);
  await toBottom.click();
  assert.ok((await measure()).gap <= 1, "explicit jump should restore bottom follow");
  await toBottom.waitFor({ state: "hidden" });

  // A turn above the viewport changes height while the top edge of the viewport cuts through a prompt card.
  // The card keeps a transform from its entry animation, and Chromium cannot anchor to content inside it:
  // the row has to opt out of scroll anchoring so that the content after it is used instead.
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
} finally {
  await browser?.close();
  await server.close();
}
