// 可选的布局回归，依赖本机 Chrome、独立安装的 playwright-core 和已启动的 dev:renderer。
// 只访问回环地址的模拟页面，不连接 Electron 或用户的浏览器配置。复现步骤见 docs/FRONTEND_VERIFICATION.md。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const port = Number(process.env.VITE_DEV_PORT || 5173);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const origin = "http://127.0.0.1:" + port;
const output = process.env.ACTSPACE_LAYOUT_REPORT;
if (output) await mkdir(output, { recursive: true });

const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const widths = [480, 600, 640, 700, 735, 820, 879, 880, 881, 1120, 1440];

async function checkLayout(browser, theme, scale, simulatedPlatform) {
  const page = await browser.newPage({
    viewport: { width: 480, height: 740 },
    locale: "zh-CN", colorScheme: theme, deviceScaleFactor: scale,
  });
  // 只切换模拟页面读到的平台标识，覆盖其他平台的窗口留白分支。
  if (simulatedPlatform) {
    await page.addInitScript(platform => {
      Object.defineProperty(navigator, "platform", { value: platform });
    }, simulatedPlatform);
  }
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  try {
    await page.goto(origin + "/?mock=long-session", { timeout: 90000 });
    const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
    const prefix = simulatedPlatform ? simulatedPlatform.split(" ")[0] + "-" : "";
    // 模拟数据带有启动失败提示，用户可以立即关闭。
    const notice = button(page, "关闭插件提示");
    await notice.click();
    await button(page, "打开面板").click();
    await button(page, "上下文").click();
    const tab = page.getByRole("tab", { name: "上下文", exact: true });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 740 });
      await page.locator(width < 880 ? '[data-compact-panel-open="true"]' : '[role="separator"]').first().waitFor();
      await tab.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const measurements = await page.evaluate(() => {
        const controls = Array.from(document.querySelectorAll(".chrome-left .chrome-button"));
        const rects = controls.map(control => control.getBoundingClientRect());
        const firstTab = document.querySelector('[role="tablist"] [role="tab"]');
        const group = firstTab?.parentElement?.getBoundingClientRect();
        return {
          leftInset: parseFloat(getComputedStyle(document.querySelector(".chrome-left")).paddingLeft),
          lastEdge: rects.at(-1)?.right, tabStart: group?.left,
          controls: rects.map(rect => [rect.width, rect.height]),
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      const label = prefix + [theme, scale, width].join("-");
      assert.equal(measurements.leftInset, mac ? 86 : 16, label + " 左上角窗口按钮留白");
      assert.deepEqual(measurements.controls, [[22, 22], [22, 22], [22, 22]], label + " 窗口按钮尺寸变化");
      assert.ok(measurements.tabStart >= measurements.lastEdge, label + " 右栏标签压住导航");
      assert.ok(measurements.pageOverflow <= 1, label + " 页面横向溢出");
      if (output) await page.screenshot({ path: join(output, label + ".png"), animations: "disabled" });
    }
    // 低高度下，滚到最后一个导航项并通过真实点击命中，不能只断言节点存在。
    await button(page, "关闭面板").click();
    await page.setViewportSize({ width: 1120, height: 480 });
    if (await button(page, "展开会话侧栏").isVisible()) await button(page, "展开会话侧栏").click();
    await button(page, "设置").click();
    const nav = page.getByRole("navigation", { name: "设置导航" });
    const update = button(nav, "更新");
    await update.click();
    assert.equal((await nav.boundingBox())?.y, mac ? 44 : 0, "设置顶部应按平台预留窗口按钮空间");
    assert.equal(await update.getAttribute("aria-current"), "page");
    assert.ok(await nav.evaluate(node => node.clientHeight >= node.scrollHeight || getComputedStyle(node).overflowY === "auto"));
    for (const [width, height] of [[480, 740], [820, 740], [1120, 420]]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(() => {
        const selected = document.querySelector('nav[aria-label="设置导航"] [aria-current="page"]');
        if (!selected) return false;
        const rect = selected.getBoundingClientRect();
        return rect.x >= 0 && rect.right <= innerWidth && rect.y >= 0 && rect.bottom <= innerHeight;
      });
    }
    assert.deepEqual(errors, []);
    console.log(simulatedPlatform || "本机", theme, scale, "布局和设置导航通过");
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const theme of ["light", "dark"]) {
    for (const scale of [1, 1.25, 1.5, 1.75, 2]) await checkLayout(browser, theme, scale);
    const others = { win32: "Win32", darwin: "MacIntel", linux: "Linux x86_64" };
    for (const [name, platform] of Object.entries(others)) {
      if (name !== process.platform) await checkLayout(browser, theme, 1, platform);
    }
  }
} finally {
  await browser.close();
}
