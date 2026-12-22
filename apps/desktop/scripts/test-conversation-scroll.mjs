/** Chromium lays out offscreen turns lazily. jsdom cannot reproduce scroll anchoring. */
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1400, height: 812 } });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mock=long-session`);
  const viewport = page.getByLabel("会话消息", { exact: true });
  await viewport.locator("[data-conversation-turn-id]").nth(39).waitFor({ state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  const measure = () => viewport.evaluate(async (el) => {
    // Wait through layout and the ResizeObserver delivery after each wheel input.
    for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
    return { height: el.scrollHeight, gap: el.scrollHeight - el.scrollTop - el.clientHeight };
  });
  const toBottom = page.getByRole("button", { name: "滚动到底部" });
  const box = await viewport.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const start = await measure();
  assert.ok(start.gap <= 1, "session should open at the bottom");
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
} finally {
  await browser?.close();
  await server.close();
}
