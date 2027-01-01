/**
 * Real Chromium layout regression for the Space right-panel tabs; no IPC, application data, or Provider.
 * jsdom does no layout, so the floating close button overlapping the label or 看板's blue dot can only be measured here:
 *  - every tab keeps the label button and 16×16 close button full size; the text and optional status dot keep at least
 *    4px before the close button on rest, hover, keyboard focus, selected and unselected tabs, across 320/390/480/530/640
 *    panel widths in light and dark themes;
 *  - hovering or focusing a tab never moves the label, close button, or neighboring tabs;
 *  - the tab scroller, overflow menu, and right-side 「+」 / fold chrome controls do not overlap; narrow panels use the
 *    overflow control while 480px+ show all six tabs;
 *  - the text edge and status dot win hit-testing while hovered/focused, and clicking a label switches while clicking
 *    the close button closes without triggering the other action.
 */
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({
  root: desktop,
  configFile: resolve(desktop, "vite.config.mts"),
  server: { host: "127.0.0.1", port: 0, strictPort: false },
});
const WIDTHS = [320, 390, 480, 530, 640];
const THEMES = ["light", "dark"];
const LABELS = ["成员", "看板", "库", "动态", "统计", "指令"];
const ID_BY_LABEL = { 成员: "members", 看板: "board", 库: "library", 动态: "activity", 统计: "stats", 指令: "instructions" };

function readLayout() {
  const round = (value) => Math.round(value * 100) / 100;
  const rectFrom = (box) => ({
    left: round(box.left),
    right: round(box.right),
    top: round(box.top),
    bottom: round(box.bottom),
    width: round(box.width),
    height: round(box.height),
  });
  const rect = (element) => rectFrom(element.getBoundingClientRect());
  const textRect = (element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return rectFrom(range.getBoundingClientRect());
  };
  const strip = document.querySelector('[role="tablist"][aria-label="右侧面板标签"]');
  const scroller = strip.firstElementChild;
  const scrollerRect = scroller.getBoundingClientRect();
  const overflow = strip.querySelector('button[aria-label="所有标签页"]');
  const plus = document.querySelector('button[aria-label="新建右侧面板对象"]');
  const fold = document.querySelector('button[aria-label="关闭面板"]');
  const tabs = [...strip.querySelectorAll("[data-tab-id]")].map((group) => {
    const tab = group.querySelector('[role="tab"]');
    const close = group.querySelector('button[aria-label^="关闭"]');
    const badge = group.querySelector('[role="img"]');
    const groupRect = rect(group);
    const text = textRect(tab);
    const closeRect = rect(close);
    const badgeRect = badge ? rect(badge) : null;
    return {
      id: group.dataset.tabId,
      label: tab.textContent,
      selected: tab.getAttribute("aria-selected") === "true",
      group: { ...groupRect, normalizedLeft: round(groupRect.left - scrollerRect.left + scroller.scrollLeft) },
      tab: rect(tab),
      text,
      close: closeRect,
      closeOpacity: getComputedStyle(close).opacity,
      badge: badgeRect,
      textToClose: round(closeRect.left - text.right),
      badgeToClose: badgeRect ? round(closeRect.left - badgeRect.right) : null,
    };
  });
  return {
    panel: rect(document.querySelector('aside[aria-label="Space 右栏"]')),
    strip: rect(strip),
    scroller: {
      ...rect(scroller),
      scrollLeft: scroller.scrollLeft,
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
    },
    overflow: overflow ? rect(overflow) : null,
    overflowExpanded: overflow?.getAttribute("aria-expanded") ?? null,
    plus: plus ? rect(plus) : null,
    fold: fold ? rect(fold) : null,
    activeTabId: strip.querySelector('[role="tab"][aria-selected="true"]')?.closest("[data-tab-id]")?.dataset.tabId ?? null,
    tabs,
  };
}

function near(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);
}

function tabOf(layout, label) {
  const found = layout.tabs.find((tab) => tab.label === label);
  assert.ok(found, `missing tab ${label}`);
  return found;
}

function assertNoOverlap(layout, label) {
  assert.deepEqual(layout.tabs.map((tab) => tab.label), LABELS, `${label}: unexpected tabs`);
  for (const tab of layout.tabs) {
    assert.equal(tab.tab.height, 30, `${label}/${tab.label}: label height changed`);
    assert.equal(tab.close.width, 16, `${label}/${tab.label}: close hit width changed`);
    assert.equal(tab.close.height, 16, `${label}/${tab.label}: close hit height changed`);
    assert.ok(tab.tab.width >= tab.text.width - 0.5, `${label}/${tab.label}: label button shrank below its text`);
    assert.ok(tab.textToClose >= 4, `${label}/${tab.label}: text is ${tab.textToClose}px from close (expected ≥ 4px)`);
    assert.ok(tab.close.left >= tab.text.right + 4 - 0.05, `${label}/${tab.label}: close overlaps text`);
    assert.ok(tab.close.left >= tab.group.left && tab.close.right <= tab.group.right + 0.05, `${label}/${tab.label}: close escapes group`);
    near(tab.group.right - tab.close.right, 2, 0.05, `${label}/${tab.label}: close right inset changed`);
    if (tab.id === "board") {
      assert.ok(tab.badge, `${label}/看板: status dot missing`);
      assert.equal(tab.badge.width, 6, `${label}/看板: status dot width changed`);
      assert.equal(tab.badge.height, 6, `${label}/看板: status dot height changed`);
      assert.ok(tab.badge.left >= tab.text.right - 0.5, `${label}/看板: status dot overlaps text`);
      assert.ok(tab.badgeToClose >= 4, `${label}/看板: status dot is ${tab.badgeToClose}px from close (expected ≥ 4px)`);
      assert.ok(tab.badge.right <= tab.close.left - 4 + 0.05, `${label}/看板: close overlaps status dot`);
    } else {
      assert.equal(tab.badge, null, `${label}/${tab.label}: unexpected status dot`);
    }
  }
}

function assertChrome(layout, label, width) {
  const { panel, strip, scroller, overflow, plus, fold } = layout;
  assert.equal(Math.round(panel.width), width, `${label}: panel width changed`);
  assert.ok(strip.left >= panel.left - 0.5 && strip.right <= panel.right + 0.5, `${label}: tab strip escapes panel`);
  assert.ok(plus && fold, `${label}: missing right chrome controls`);
  assert.equal(plus.width, 22, `${label}: 「+」 width changed`);
  assert.equal(fold.width, 22, `${label}: fold width changed`);
  assert.ok(plus.left >= panel.left && fold.right <= panel.right + 0.5, `${label}: chrome controls escape panel`);
  assert.ok(plus.top >= 0 && plus.bottom <= 44 && fold.top >= 0 && fold.bottom <= 44, `${label}: chrome controls leave the 44px strip`);
  assert.ok(plus.right <= fold.left - 3.9, `${label}: 「+」 overlaps fold control`);
  assert.ok(scroller.right <= plus.left - 8, `${label}: tab scroller reaches under right chrome controls`);
  const hasOverflow = scroller.scrollWidth > scroller.clientWidth + 1;
  assert.equal(overflow !== null, hasOverflow, `${label}: overflow control does not match scroller overflow`);
  assert.equal(hasOverflow, width <= 390, `${label}: expected overflow only on narrow panels (scroll ${scroller.scrollWidth}/${scroller.clientWidth})`);
  if (overflow) {
    assert.equal(overflow.width, 24, `${label}: overflow width changed`);
    assert.equal(overflow.height, 24, `${label}: overflow height changed`);
    assert.ok(overflow.right <= plus.left - 4, `${label}: overflow control overlaps 「+」`);
    assert.equal(layout.overflowExpanded, "false", `${label}: overflow menu unexpectedly open`);
  }
  for (const tab of layout.tabs) {
    const visible = Math.min(tab.group.right, scroller.right) - Math.max(tab.group.left, scroller.left) > 0.5;
    if (visible) assert.ok(Math.min(tab.group.right, scroller.right) <= plus.left - 8, `${label}/${tab.label}: visible tab sits under right chrome controls`);
  }
  const active = layout.tabs.find((tab) => tab.id === layout.activeTabId);
  assert.ok(active, `${label}: no active tab`);
  assert.ok(active.group.left >= scroller.left - 1 && active.group.right <= scroller.right + 1, `${label}: active tab is not scrolled into view`);
}

function assertStable(before, after, label) {
  assert.equal(after.tabs.length, before.tabs.length, `${label}: tab count changed`);
  for (let index = 0; index < before.tabs.length; index++) {
    const a = before.tabs[index];
    const b = after.tabs[index];
    assert.equal(b.id, a.id, `${label}: tab order changed`);
    assert.equal(b.selected, a.selected, `${label}/${a.label}: selection changed`);
    near(b.group.width, a.group.width, 0.01, `${label}/${a.label}: group width changed`);
    near(b.group.height, a.group.height, 0.01, `${label}/${a.label}: group height changed`);
    near(b.group.normalizedLeft, a.group.normalizedLeft, 0.5, `${label}/${a.label}: group moved`);
    near(b.tab.width, a.tab.width, 0.01, `${label}/${a.label}: label width changed`);
    near(b.tab.height, a.tab.height, 0.01, `${label}/${a.label}: label height changed`);
    near(b.close.left - b.group.left, a.close.left - a.group.left, 0.01, `${label}/${a.label}: close moved`);
    near(b.close.width, a.close.width, 0.01, `${label}/${a.label}: close width changed`);
    near(b.close.height, a.close.height, 0.01, `${label}/${a.label}: close height changed`);
    near(b.textToClose, a.textToClose, 0.05, `${label}/${a.label}: text gap changed`);
    if (a.badge) near(b.badge.left - b.group.left, a.badge.left - a.group.left, 0.01, `${label}/${a.label}: status dot moved`);
  }
}

async function hitTargets(page, id) {
  return page.evaluate((id) => {
    const group = document.querySelector(`[data-tab-id="${id}"]`);
    const tab = group.querySelector('[role="tab"]');
    const close = group.querySelector('button[aria-label^="关闭"]');
    const badge = group.querySelector('[role="img"]');
    const scrollerBox = document.querySelector('[role="tablist"][aria-label="右侧面板标签"]').firstElementChild.getBoundingClientRect();
    const tabBox = tab.getBoundingClientRect();
    const closeBox = close.getBoundingClientRect();
    const badgeBox = badge?.getBoundingClientRect() ?? null;
    const visible = (box) => box.left >= scrollerBox.left - 0.5 && box.right <= scrollerBox.right + 0.5
      && box.top >= scrollerBox.top - 0.5 && box.bottom <= scrollerBox.bottom + 0.5;
    const contains = (parent, node) => parent === node || parent.contains(node);
    const edgePoint = { x: tabBox.right - 1.5, y: tabBox.top + tabBox.height / 2 };
    const closePoint = { x: closeBox.left + closeBox.width / 2, y: closeBox.top + closeBox.height / 2 };
    const badgePoint = badgeBox ? { x: badgeBox.left + badgeBox.width / 2, y: badgeBox.top + badgeBox.height / 2 } : null;
    const textEdgeVisible = visible({ left: edgePoint.x, right: edgePoint.x, top: tabBox.top, bottom: tabBox.bottom });
    const closeVisible = visible(closeBox);
    const badgeVisible = badgeBox ? visible(badgeBox) : true;
    return {
      textEdgeVisible,
      closeVisible,
      badgeVisible,
      closeHitsClose: closeVisible ? contains(close, document.elementFromPoint(closePoint.x, closePoint.y)) : null,
      textEdgeHitsLabel: textEdgeVisible ? contains(tab, document.elementFromPoint(edgePoint.x, edgePoint.y)) : null,
      badgeHitsBadge: badge && badgeVisible ? contains(badge, document.elementFromPoint(badgePoint.x, badgePoint.y)) : null,
    };
  }, id);
}

function assertHitTargets(hit, label, requireAll = false) {
  if (requireAll) {
    assert.ok(hit.closeVisible, `${label}: close button should be fully visible in the wide panel`);
    assert.ok(hit.textEdgeVisible, `${label}: label text edge should be visible in the wide panel`);
    assert.ok(hit.badgeVisible, `${label}: status dot should be visible in the wide panel`);
  }
  if (hit.closeVisible) assert.ok(hit.closeHitsClose, `${label}: close center must hit the close button`);
  if (hit.textEdgeVisible) assert.ok(hit.textEdgeHitsLabel, `${label}: right edge of label text must hit the label, not the close button`);
  if (hit.badgeVisible && hit.badgeHitsBadge !== null) assert.ok(hit.badgeHitsBadge, `${label}: status dot must hit itself, not the close button`);
}

async function openSpace(browser, port, width, theme) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: 1,
    locale: "zh-CN",
    colorScheme: theme,
  });
  await context.addInitScript(({ width, theme }) => {
    localStorage.setItem("actspace.appearance.v1", JSON.stringify({ version: 1, theme }));
    localStorage.setItem("actspace.workbench.layout.v1", JSON.stringify({ leftMode: "expanded", leftWidth: 260, rightWidth: width }));
  }, { width, theme });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${port}/?mock=space&pushes=off`);
  await page.getByRole("button", { name: "关闭插件提示" }).click({ timeout: 1500 }).catch(() => {});
  await page.getByRole("button", { name: /^结算页改版/ }).first().click();
  const strip = page.getByRole("tablist", { name: "右侧面板标签" });
  await strip.getByRole("tab", { name: "成员" }).waitFor();
  // Trigger the real view-store action so 看板 shows its existing status dot without fabricating data.
  await page.evaluate(async () => {
    const { viewActions, viewStore } = await import("/src/renderer/components/space/model/view-store.ts");
    const state = viewStore.getState();
    const spaceId = Object.keys(state.spaces).find((key) => key.startsWith("spc_"));
    viewActions.markBoardChanged(spaceId);
  });
  await strip.getByRole("img", { name: "看板有新变化" }).waitFor();
  // Match the reported state: 动态 selected, 统计 unselected.
  await strip.getByRole("tab", { name: "动态" }).click();
  await page.waitForFunction(() => document.querySelector('[data-tab-id="activity"] [role="tab"]')?.getAttribute("aria-selected") === "true");
  await page.mouse.move(1, 1);
  await waitForNoHover(page);
  return { context, page, strip, errors };
}

async function waitForHover(page, id) {
  await page.waitForFunction((id) => {
    const group = document.querySelector(`[data-tab-id="${id}"]`);
    return group?.matches(":hover") && getComputedStyle(group.querySelector('button[aria-label^="关闭"]')).opacity === "1";
  }, id);
}

async function waitForNoHover(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('[role="tablist"][aria-label="右侧面板标签"] button[aria-label^="关闭"]')]
    .every((close) => getComputedStyle(close).opacity === "0"));
}

async function focusTabWithKeyboard(page, strip, label) {
  const tab = strip.getByRole("tab", { name: label });
  await tab.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await page.waitForFunction((label) => {
    const active = document.activeElement;
    return active?.getAttribute("role") === "tab" && active.textContent === label && active.matches(":focus-visible");
  }, label);
  const id = ID_BY_LABEL[label];
  await page.waitForFunction((id) => getComputedStyle(document.querySelector(`[data-tab-id="${id}"] button[aria-label^="关闭"]`)).opacity === "1", id);
}

let browser;
try {
  await server.listen();
  const port = server.httpServer.address().port;
  browser = await chromium.launch({ channel: "chrome" });
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const label = `${width}/${theme}`;
      const { context, page, strip, errors } = await openSpace(browser, port, width, theme);
      try {
        const rest = await page.evaluate(readLayout);
        assertChrome(rest, `${label}/rest`, width);
        assertNoOverlap(rest, `${label}/rest`);
        assert.equal(tabOf(rest, "动态").selected, true, `${label}: 动态 should be selected`);
        assert.equal(tabOf(rest, "统计").selected, false, `${label}: 统计 should be unselected`);
        for (const close of rest.tabs) assert.equal(close.closeOpacity, "0", `${label}/${close.label}: close shown at rest`);

        // Mouse hover: the reported unselected two-character tab, the selected tab, the badge tab, and the one-character tab.
        for (const name of ["统计", "动态", "看板", "库"]) {
          const id = ID_BY_LABEL[name];
          await strip.getByRole("tab", { name }).hover();
          await waitForHover(page, id);
          const hovered = await page.evaluate(readLayout);
          assertStable(rest, hovered, `${label}/hover ${name}`);
          assertNoOverlap(hovered, `${label}/hover ${name}`);
          assert.equal(tabOf(hovered, name).closeOpacity, "1", `${label}/hover ${name}: close not shown`);
          assertHitTargets(await hitTargets(page, id), `${label}/hover ${name}`, width >= 480);
        }
        await page.mouse.move(1, 1);
        await waitForNoHover(page);
        const afterHover = await page.evaluate(readLayout);
        assertStable(rest, afterHover, `${label}/after hover`);
        assertNoOverlap(afterHover, `${label}/after hover`);

        // Keyboard: focus the unselected 统计 label, then its close button; repeat on the selected 动态 label.
        for (const name of ["统计", "动态"]) {
          const id = ID_BY_LABEL[name];
          await focusTabWithKeyboard(page, strip, name);
          const focused = await page.evaluate(readLayout);
          assertStable(rest, focused, `${label}/focus ${name}`);
          assertNoOverlap(focused, `${label}/focus ${name}`);
          assert.equal(tabOf(focused, name).closeOpacity, "1", `${label}/focus ${name}: close not shown on keyboard focus`);
          const labelFocus = await hitTargets(page, id);
          assertHitTargets(labelFocus, `${label}/focus ${name}`, width >= 480);
          assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== "none"), true, `${label}/focus ${name}: label focus outline missing`);
          await page.keyboard.press("Tab");
          await page.waitForFunction((name) => {
            const active = document.activeElement;
            return active?.tagName === "BUTTON" && active.getAttribute("aria-label") === `关闭 ${name}` && active.matches(":focus-visible");
          }, name);
          await page.waitForFunction((id) => getComputedStyle(document.querySelector(`[data-tab-id="${id}"] button[aria-label^="关闭"]`)).opacity === "1", id);
          const focusedClose = await page.evaluate(readLayout);
          assertStable(rest, focusedClose, `${label}/focus ${name} close`);
          assertNoOverlap(focusedClose, `${label}/focus ${name} close`);
          assertHitTargets(await hitTargets(page, id), `${label}/focus ${name} close`, width >= 480);
          assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== "none"), true, `${label}/focus ${name} close: focus outline missing`);
        }

        // Real clicks: label switches without closing; close buttons close without switching the selected tab.
        await strip.getByRole("tab", { name: "统计" }).click();
        await page.waitForFunction(() => document.querySelector('[data-tab-id="stats"] [role="tab"]')?.getAttribute("aria-selected") === "true");
        let clicked = await page.evaluate(readLayout);
        assert.equal(clicked.tabs.length, 6, `${label}/click label: tab count changed`);
        assert.equal(clicked.activeTabId, "stats", `${label}/click label: did not select 统计`);
        await strip.getByRole("tab", { name: "指令" }).hover();
        await waitForHover(page, "instructions");
        await strip.getByRole("button", { name: "关闭 指令" }).click();
        await strip.getByRole("tab", { name: "指令" }).waitFor({ state: "detached" });
        clicked = await page.evaluate(readLayout);
        assert.equal(clicked.tabs.length, 5, `${label}/close unselected: tab count`);
        assert.equal(clicked.activeTabId, "stats", `${label}/close unselected: active tab changed`);
        await strip.getByRole("tab", { name: "统计" }).hover();
        await waitForHover(page, "stats");
        await strip.getByRole("button", { name: "关闭 统计" }).click();
        await strip.getByRole("tab", { name: "统计" }).waitFor({ state: "detached" });
        clicked = await page.evaluate(readLayout);
        assert.equal(clicked.tabs.length, 4, `${label}/close selected: tab count`);
        assert.equal(clicked.activeTabId, "activity", `${label}/close selected: active tab should move to neighbor`);
        assert.equal(tabOf(clicked, "动态").selected, true, `${label}/close selected: neighbor not selected`);
        assert.deepEqual(errors, [], `${label}: page errors`);
        console.log(`PASS ${label}: six tabs fit=${width >= 480}; text/status-dot gaps ≥ 4px; hover/keyboard stable; chrome and clicks separated`);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
