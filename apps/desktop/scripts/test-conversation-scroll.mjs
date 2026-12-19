/** Chromium lays out offscreen turns lazily. jsdom cannot reproduce scroll anchoring. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const playwrightPath = process.env.ACTSPACE_PLAYWRIGHT_MODULE;
if (!playwrightPath) throw new Error("Set ACTSPACE_PLAYWRIGHT_MODULE to an installed playwright module.");
const { chromium } = await import(pathToFileURL(playwrightPath));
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
      await page.getByRole("button", { name: "滚动到底部" }).waitFor();
    }
  }
  assert.ok(previous.gap <= 4, `round trip left a gap of ${previous.gap}px`);
  await page.mouse.wheel(0, -800);
  await page.getByRole("button", { name: "滚动到底部" }).click();
  assert.ok((await measure()).gap <= 1, "explicit jump should restore bottom follow");
  await page.getByRole("button", { name: "滚动到底部" }).waitFor({ state: "hidden" });
} finally {
  await browser?.close();
  await server.close();
}
