/**
 * Real Chromium layout regression for the Space right-panel tabs; no IPC, application data, or Provider.
 * jsdom does no layout, so these can only be measured here:
 *  - every floating tab keeps its label and 16×16 close button full size, with text and 看板 status dot at least 4px
 *    before the close button (6px in regular layout, 4px in compact narrow layout);
 *  - fixed widths keep absolute product contracts: 320px shows the overflow menu, 390/480/530/640px show no overflow
 *    (390px both with and without the 看板 dot keeps all six titles/close buttons complete, hittable and scrollLeft=0);
 *    320/390px use compact 4px spacing and 480/530/640px use regular 6px spacing;
 *  - only the actual critical widths around the overflow edge (with/without the dot) and the compact→regular boundary
 *    are derived from independently measured text widths, tab/button geometry and the scroll viewport shell;
 *  - a tab whose title is clipped (fully or down to a few unrecognizable pixels) never keeps a visible or clickable
 *    orphan close button; clicking the same scroller-left+12 coordinate neither closes a clipped tab nor bypasses the
 *    title, and active/focused close buttons and the main-strip keyboard path stay reachable;
 *  - hover/keyboard/click never move tabs or neighbors and never cross-trigger switch vs close; real Tab / Shift+Tab
 *    navigation scrolls the whole focused floating tab into view before its close button is reached (320/390 light+dark);
 *    right-side 「+」 / fold controls and the existing overflow control never overlap; ordinary non-floating right-panel
 *    tabs are unchanged.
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
const THEMES = ["light", "dark"];
const LABELS = ["成员", "看板", "库", "动态", "统计", "指令"];
const ID_BY_LABEL = { 成员: "members", 看板: "board", 库: "library", 动态: "activity", 统计: "stats", 指令: "instructions" };
const FULL_WIDTHS = [320, 390, 480, 530, 640];
const FIXED_LAYOUT = {
  320: { overflow: true, compact: true },
  390: { overflow: false, compact: true },
  480: { overflow: false, compact: false },
  530: { overflow: false, compact: false },
  640: { overflow: false, compact: false },
};
const TAB_GAP = 4;
const BADGE_BLOCK_WIDTH = 10; // 4px gap between label and dot + 6px dot
const COMPACT_MAX_CONTENT_WIDTH = 390;
const OVERFLOW_TOLERANCE = 1; // the strip treats content overflowing the viewport by at most 1px as fitting
const COMPACT_LAYOUT = { left: 2, right: 20, closeInset: 0, closeGap: 4 };
const REGULAR_LAYOUT = { left: 10, right: 24, closeInset: 2, closeGap: 6 };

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
  const textBox = (element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect();
  };
  const strip = document.querySelector('[role="group"][aria-label="面板操作"]');
  const stripStyle = getComputedStyle(strip);
  const stripPaddingLeft = Number.parseFloat(stripStyle.paddingLeft) || 0;
  const stripPaddingRight = Number.parseFloat(stripStyle.paddingRight) || 0;
  const stripContentWidth = strip.clientWidth - stripPaddingLeft - stripPaddingRight;
  const scroller = strip.querySelector("[data-tab-scroller]");
  const scrollerRect = scroller.getBoundingClientRect();
  const overflow = strip.querySelector('button[aria-label="所有标签页"]');
  const plus = document.querySelector('button[aria-label="添加面板"]');
  const fold = document.querySelector('button[aria-label="关闭面板"]');
  const visibleWidth = (left, right) => round(Math.max(0, Math.min(right, scrollerRect.right) - Math.max(left, scrollerRect.left)));
  const tabs = [...strip.querySelectorAll("[data-tab-id]")].map((group) => {
    const tab = group.querySelector('[role="tab"]');
    const close = group.querySelector('button[aria-label^="隐藏 "]');
    const badge = group.querySelector('[role="img"]');
    const groupStyle = getComputedStyle(group);
    const closeStyle = getComputedStyle(close);
    const groupRect = rect(group);
    const rawTextBox = textBox(tab);
    const text = rectFrom(rawTextBox);
    const closeRect = rect(close);
    const badgeRect = badge ? rect(badge) : null;
    return {
      id: group.dataset.tabId,
      label: tab.textContent,
      selected: tab.getAttribute("aria-selected") === "true",
      group: {
        ...groupRect,
        normalizedLeft: round(groupRect.left - scrollerRect.left + scroller.scrollLeft),
        paddingLeft: groupStyle.paddingLeft,
        paddingRight: groupStyle.paddingRight,
      },
      tab: rect(tab),
      text,
      textWidthRaw: rawTextBox.width,
      close: closeRect,
      closeOpacity: closeStyle.opacity,
      closePointerEvents: closeStyle.pointerEvents,
      badge: badgeRect,
      textToClose: round(closeRect.left - text.right),
      badgeToClose: badgeRect ? round(closeRect.left - badgeRect.right) : null,
      labelFullyVisible: text.left >= scrollerRect.left - 0.5 && text.right <= scrollerRect.right + 0.5,
      textVisibleWidth: visibleWidth(text.left, text.right),
      closeVisibleWidth: visibleWidth(closeRect.left, closeRect.right),
    };
  });
  return {
    panel: rect(document.querySelector('aside[aria-label="Space 右栏"]')),
    strip: {
      ...rect(strip),
      clientWidth: strip.clientWidth,
      paddingLeft: round(stripPaddingLeft),
      paddingRight: round(stripPaddingRight),
      contentWidth: round(stripContentWidth),
    },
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

function layoutMode(compact) {
  return compact ? COMPACT_LAYOUT : REGULAR_LAYOUT;
}

function regularFirstPanelWidth(metrics) {
  return Math.ceil(COMPACT_MAX_CONTENT_WIDTH + metrics.shellDelta - 1e-6);
}

function isCompactWidth(width, metrics) {
  return width < regularFirstPanelWidth(metrics);
}

function expectedGroupWidth(metrics, label, compact, badge) {
  const mode = layoutMode(compact);
  return mode.left + metrics.textWidths[label] + mode.right + (label === "看板" && badge ? BADGE_BLOCK_WIDTH : 0);
}

function expectedContentWidth(metrics, compact, badge) {
  const tabsWidth = LABELS.reduce((sum, label) => sum + expectedGroupWidth(metrics, label, compact, badge), 0);
  return tabsWidth + (LABELS.length - 1) * TAB_GAP;
}

function overflowBoundary(metrics, badge) {
  // Chromium exposes integer scrollWidth/clientWidth: round the measured compact content width and shell,
  // then apply the strip's 1px overflow tolerance (e.g. 291.25 -> 291 + 83 - 1 = 373).
  const roundedContent = Math.round(expectedContentWidth(metrics, true, badge));
  return roundedContent + Math.round(metrics.shellDelta) - OVERFLOW_TOLERANCE;
}

function expectedOverflow(width, badge, metrics) {
  return width < overflowBoundary(metrics, badge);
}

async function probeMetrics(browser, port, theme) {
  const { context, page } = await openSpace(browser, port, 530, theme, true);
  try {
    const layout = await page.evaluate(readLayout);
    const textWidths = Object.fromEntries(layout.tabs.map((tab) => [tab.label, tab.textWidthRaw]));
    for (const label of LABELS) assert.ok(Number.isFinite(textWidths[label]) && textWidths[label] > 0, `${theme}: missing measured text width for ${label}`);
    assert.equal(layout.tabs.length, LABELS.length, `${theme}: probe expected six tabs`);
    const shellDelta = layout.panel.width - layout.strip.contentWidth;
    assert.ok(shellDelta > 0, `${theme}: invalid shell delta ${shellDelta}`);
    return { textWidths, shellDelta };
  } finally {
    await context.close();
  }
}

function assertNoOverlap(layout, label, { badge, metrics, compact }) {
  assert.deepEqual(layout.tabs.map((tab) => tab.label), LABELS, `${label}: unexpected tabs`);
  const mode = layoutMode(compact);
  const expectedGap = mode.closeGap;
  for (let index = 0; index < layout.tabs.length; index++) {
    const tab = layout.tabs[index];
    assert.equal(tab.tab.height, 30, `${label}/${tab.label}: label height changed`);
    assert.equal(tab.close.width, 16, `${label}/${tab.label}: close hit width changed`);
    assert.equal(tab.close.height, 16, `${label}/${tab.label}: close hit height changed`);
    assert.ok(tab.tab.width >= tab.text.width - 0.5, `${label}/${tab.label}: label button shrank below its text`);
    near(tab.tab.width, metrics.textWidths[tab.label], 0.5, `${label}/${tab.label}: label width vs probe text width`);
    near(tab.group.width, expectedGroupWidth(metrics, tab.label, compact, badge), 0.75, `${label}/${tab.label}: group width vs measured text/button geometry`);
    if (index > 0) {
      const previous = layout.tabs[index - 1];
      near(tab.group.normalizedLeft - (previous.group.normalizedLeft + previous.group.width), TAB_GAP, 0.75, `${label}/${tab.label}: gap from previous tab`);
    }
    assert.ok(tab.textToClose >= 4, `${label}/${tab.label}: text is ${tab.textToClose}px from close (expected ≥ 4px)`);
    assert.ok(tab.close.left >= tab.text.right + 4 - 0.05, `${label}/${tab.label}: close overlaps text`);
    assert.ok(tab.close.left >= tab.group.left && tab.close.right <= tab.group.right + 0.05, `${label}/${tab.label}: close escapes group`);
    assert.equal(tab.group.paddingLeft, `${mode.left}px`, `${label}/${tab.label}: ${compact ? "compact" : "regular"} left padding`);
    assert.equal(tab.group.paddingRight, `${mode.right}px`, `${label}/${tab.label}: ${compact ? "compact" : "regular"} right padding`);
    near(tab.group.right - tab.close.right, mode.closeInset, 0.05, `${label}/${tab.label}: close right inset`);
    if (tab.id === "board" && badge) {
      assert.ok(tab.badge, `${label}/看板: status dot missing`);
      assert.equal(tab.badge.width, 6, `${label}/看板: status dot width changed`);
      assert.equal(tab.badge.height, 6, `${label}/看板: status dot height changed`);
      near(tab.badge.left - tab.text.right, BADGE_BLOCK_WIDTH - 6, 0.75, `${label}/看板: gap between text and status dot`);
      assert.ok(tab.badge.left >= tab.text.right - 0.5, `${label}/看板: status dot overlaps text`);
      near(tab.badgeToClose, expectedGap, 0.05, `${label}/看板: status dot gap to close`);
      assert.ok(tab.badge.right <= tab.close.left - 4 + 0.05, `${label}/看板: close overlaps status dot`);
    } else {
      assert.equal(tab.badge, null, `${label}/${tab.label}: unexpected status dot`);
      near(tab.textToClose, expectedGap, 0.05, `${label}/${tab.label}: text gap to close`);
    }
    if (!tab.labelFullyVisible) {
      assert.equal(tab.closePointerEvents, "none", `${label}/${tab.label}: clipped title must not leave a clickable close button`);
    }
  }
}

function assertChrome(layout, label, { width, badge, metrics, compact, overflowExpected, requireFullLayout = false }) {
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
  const expectedContent = expectedContentWidth(metrics, compact, badge);
  assert.equal(overflow !== null, hasOverflow, `${label}: overflow control does not match scroller overflow`);
  assert.equal(hasOverflow, overflowExpected, `${label}: expected overflow=${overflowExpected} from measured content ${expectedContent.toFixed(2)}px + shell delta ${metrics.shellDelta}px at ${width}px (scroll ${scroller.scrollWidth}/${scroller.clientWidth})`);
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
  assert.ok(active.labelFullyVisible, `${label}: active tab title is clipped`);
  assert.ok(active.group.left >= scroller.left - 1 && active.group.right <= scroller.right + 1, `${label}: active tab is not scrolled into view`);
  assert.notEqual(active.closePointerEvents, "none", `${label}: active close button is disabled`);
  if (!overflowExpected) {
    for (const tab of layout.tabs) {
      assert.ok(tab.labelFullyVisible, `${label}/${tab.label}: title is clipped without an overflow menu`);
      if (tab.badge) assert.ok(tab.badge.left >= scroller.left - 0.5 && tab.badge.right <= scroller.right + 0.5, `${label}/${tab.label}: status dot is clipped without an overflow menu`);
    }
    const contentFitsWithoutClip = requireFullLayout || scroller.clientWidth >= expectedContent - 0.01;
    if (contentFitsWithoutClip) {
      for (const tab of layout.tabs) {
        assert.ok(tab.group.left >= scroller.left - 0.5 && tab.group.right <= scroller.right + 0.5, `${label}/${tab.label}: tab group clipped in no-overflow layout`);
        if (requireFullLayout) {
          assert.ok(tab.close.left >= scroller.left - 0.5 && tab.close.right <= scroller.right + 0.5, `${label}/${tab.label}: close button clipped in fixed no-overflow layout`);
        }
      }
      assert.equal(scroller.scrollLeft, 0, `${label}: no-overflow tab strip should not be scrolled`);
    }
  }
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
    const close = group.querySelector('button[aria-label^="隐藏 "]');
    const badge = group.querySelector('[role="img"]');
    const scrollerBox = document.querySelector('[role="group"][aria-label="面板操作"]').querySelector("[data-tab-scroller]").getBoundingClientRect();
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
    assert.ok(hit.closeVisible, `${label}: close button should be fully visible in the no-overflow layout`);
    assert.ok(hit.textEdgeVisible, `${label}: label text edge should be visible in the no-overflow layout`);
    assert.ok(hit.badgeVisible, `${label}: status dot should be visible in the no-overflow layout`);
  }
  if (hit.closeVisible) assert.ok(hit.closeHitsClose, `${label}: close center must hit the close button`);
  if (hit.textEdgeVisible) assert.ok(hit.textEdgeHitsLabel, `${label}: right edge of label text must hit the label, not the close button`);
  if (hit.badgeVisible && hit.badgeHitsBadge !== null) assert.ok(hit.badgeHitsBadge, `${label}: status dot must hit itself, not the close button`);
}

async function openSpace(browser, port, width, theme, badge = true) {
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
  await page.goto(`http://127.0.0.1:${port}/?mock=space&pushes=off`, { timeout: 60000 });
  await page.getByRole("button", { name: "关闭插件提示" }).click({ timeout: 1500 }).catch(() => {});
  await page.getByRole("button", { name: /^结算页改版/ }).first().click();
  const strip = page.getByRole("group", { name: "面板操作" });
  await strip.getByRole("tablist", { name: "右侧面板标签" }).waitFor({ state: "attached" });
  await strip.getByRole("tab", { name: "成员" }).waitFor();
  if (badge) {
    // Trigger the real view-store action so 看板 shows its existing status dot without fabricating data.
    await page.evaluate(async () => {
      const { viewActions, viewStore } = await import("/src/renderer/components/space/model/view-store.ts");
      const state = viewStore.getState();
      const spaceId = Object.keys(state.spaces).find((key) => key.startsWith("spc_"));
      viewActions.markBoardChanged(spaceId);
    });
    await strip.getByRole("img", { name: "看板有新变化" }).waitFor();
  }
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
    return group?.matches(":hover") && getComputedStyle(group.querySelector('button[aria-label^="隐藏 "]')).opacity === "1";
  }, id);
}

async function waitForNoHover(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('[role="group"][aria-label="面板操作"] button[aria-label^="隐藏 "]')]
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
  await page.waitForFunction((id) => getComputedStyle(document.querySelector(`[data-tab-id="${id}"] button[aria-label^="隐藏 "]`)).opacity === "1", id);
}

async function verifyFullCase(browser, port, width, theme, badge, metrics, fixed) {
  const label = `${width}/${theme}${badge ? "" : "/plain"}`;
  const { context, page, strip, errors } = await openSpace(browser, port, width, theme, badge);
  try {
    const rest = await page.evaluate(readLayout);
    const overflowExpected = fixed.overflow;
    const compact = fixed.compact;
    const expectation = { width, badge, metrics, compact, overflowExpected, requireFullLayout: !overflowExpected };
    assertChrome(rest, `${label}/rest`, expectation);
    assertNoOverlap(rest, `${label}/rest`, expectation);
    assert.equal(tabOf(rest, "动态").selected, true, `${label}: 动态 should be selected`);
    assert.equal(tabOf(rest, "统计").selected, false, `${label}: 统计 should be unselected`);
    for (const close of rest.tabs) assert.equal(close.closeOpacity, "0", `${label}/${close.label}: close shown at rest`);
    if (!overflowExpected) {
      for (const tab of rest.tabs) {
        assertHitTargets(await hitTargets(page, tab.id), `${label}/rest ${tab.label}`, true);
      }
    }

    const requireAll = !overflowExpected;
    const hoverNames = badge ? ["统计", "动态", "看板", "库"] : ["统计", "动态", "库"];
    for (const name of hoverNames) {
      const id = ID_BY_LABEL[name];
      await strip.getByRole("tab", { name }).hover();
      await waitForHover(page, id);
      const hovered = await page.evaluate(readLayout);
      assertStable(rest, hovered, `${label}/hover ${name}`);
      assertNoOverlap(hovered, `${label}/hover ${name}`, expectation);
      assertChrome(hovered, `${label}/hover ${name}`, expectation);
      assert.equal(tabOf(hovered, name).closeOpacity, "1", `${label}/hover ${name}: close not shown`);
      assertHitTargets(await hitTargets(page, id), `${label}/hover ${name}`, requireAll);
    }
    await page.mouse.move(1, 1);
    await waitForNoHover(page);
    const afterHover = await page.evaluate(readLayout);
    assertStable(rest, afterHover, `${label}/after hover`);
    assertNoOverlap(afterHover, `${label}/after hover`, expectation);

    for (const name of ["统计", "动态"]) {
      const id = ID_BY_LABEL[name];
      await focusTabWithKeyboard(page, strip, name);
      const focused = await page.evaluate(readLayout);
      assertStable(rest, focused, `${label}/focus ${name}`);
      assertNoOverlap(focused, `${label}/focus ${name}`, expectation);
      assertChrome(focused, `${label}/focus ${name}`, expectation);
      assert.equal(tabOf(focused, name).closeOpacity, "1", `${label}/focus ${name}: close not shown on keyboard focus`);
      assertHitTargets(await hitTargets(page, id), `${label}/focus ${name}`, requireAll);
      assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== "none"), true, `${label}/focus ${name}: label focus outline missing`);
      await page.keyboard.press("Tab");
      await page.waitForFunction((name) => {
        const active = document.activeElement;
        return active?.tagName === "BUTTON" && active.getAttribute("aria-label") === `隐藏 ${name}` && active.matches(":focus-visible");
      }, name);
      await page.waitForFunction((id) => getComputedStyle(document.querySelector(`[data-tab-id="${id}"] button[aria-label^="隐藏 "]`)).opacity === "1", id);
      const focusedClose = await page.evaluate(readLayout);
      assertStable(rest, focusedClose, `${label}/focus ${name} close`);
      assertNoOverlap(focusedClose, `${label}/focus ${name} close`, expectation);
      assertChrome(focusedClose, `${label}/focus ${name} close`, expectation);
      assertHitTargets(await hitTargets(page, id), `${label}/focus ${name} close`, requireAll);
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
    await strip.getByRole("button", { name: "隐藏 指令" }).click();
    await strip.getByRole("tab", { name: "指令" }).waitFor({ state: "detached" });
    clicked = await page.evaluate(readLayout);
    assert.equal(clicked.tabs.length, 5, `${label}/close unselected: tab count`);
    assert.equal(clicked.activeTabId, "stats", `${label}/close unselected: active tab changed`);
    await strip.getByRole("tab", { name: "统计" }).hover();
    await waitForHover(page, "stats");
    await strip.getByRole("button", { name: "隐藏 统计" }).click();
    await strip.getByRole("tab", { name: "统计" }).waitFor({ state: "detached" });
    clicked = await page.evaluate(readLayout);
    assert.equal(clicked.tabs.length, 4, `${label}/close selected: tab count`);
    assert.equal(clicked.activeTabId, "activity", `${label}/close selected: active tab should move to neighbor`);
    assert.equal(tabOf(clicked, "动态").selected, true, `${label}/close selected: neighbor not selected`);
    assert.deepEqual(errors, [], `${label}: page errors`);
    console.log(`PASS ${label}: overflow=${overflowExpected}; gaps=${compact ? COMPACT_LAYOUT.closeGap : REGULAR_LAYOUT.closeGap}px; hover/focus/click stable`);
  } finally {
    await context.close();
  }
}

async function verifyLayoutOnlyCase(browser, port, width, theme, badge, metrics) {
  const label = `${width}/${theme}${badge ? "" : "/plain"}/layout`;
  const { context, page, errors } = await openSpace(browser, port, width, theme, badge);
  try {
    const overflowExpected = expectedOverflow(width, badge, metrics);
    const compact = isCompactWidth(width, metrics);
    const expectation = { width, badge, metrics, compact, overflowExpected };
    const rest = await page.evaluate(readLayout);
    assertChrome(rest, `${label}/rest`, expectation);
    assertNoOverlap(rest, `${label}/rest`, expectation);
    assert.deepEqual(errors, [], `${label}: page errors`);
    console.log(`PASS ${label}: overflow=${overflowExpected}; ${overflowExpected ? "narrow layout" : "all six titles/status dot visible"}`);
  } finally {
    await context.close();
  }
}

async function inspectPoint(page, point) {
  return page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const member = document.querySelector('[data-tab-id="members"]');
    const tab = member?.querySelector('[role="tab"]');
    const close = member?.querySelector('button[aria-label^="隐藏 "]');
    const hit = (parent) => Boolean(el && parent && (parent === el || parent.contains(el)));
    return {
      tag: el?.tagName ?? null,
      role: el?.getAttribute("role") ?? null,
      text: (el?.textContent ?? "").trim().slice(0, 20),
      ariaLabel: el?.getAttribute("aria-label") ?? null,
      inLabel: hit(tab),
      inClose: hit(close),
    };
  }, point);
}

async function verifyCoordinateAndScrollClip(browser, port, theme) {
  const label = `320/${theme}/clip`;
  const { context, page, strip, errors } = await openSpace(browser, port, 320, theme, true);
  try {
    const rest = await page.evaluate(readLayout);
    assert.equal(rest.scroller.scrollLeft, 0, `${label}: 320 active 动态 should fit without scrolling 成员 under the edge`);
    const member = tabOf(rest, "成员");
    assert.equal(member.labelFullyVisible, true, `${label}: 成员 title should be visible at rest`);
    const point = { x: rest.scroller.left + 12, y: rest.scroller.top + rest.scroller.height / 2 };
    const restPoint = await inspectPoint(page, point);
    assert.equal(restPoint.inLabel, true, `${label}: scroller-left+12 at rest should hit 成员 label: ${JSON.stringify(restPoint)}`);
    assert.equal(restPoint.inClose, false, `${label}: scroller-left+12 at rest must not hit close`);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => document.querySelector('[data-tab-id="members"] [role="tab"]')?.getAttribute("aria-selected") === "true");
    let after = await page.evaluate(readLayout);
    assert.equal(after.tabs.length, 6, `${label}: clicking 成员 label must not close any tab`);
    assert.equal(after.activeTabId, "members", `${label}: clicking 成员 label should select it`);

    // Restore 动态 active, then proactively scroll so 成员's title is either fully clipped or only a few pixels wide
    // while its 16×16 close button is geometrically fully visible at scroller-left.
    await strip.getByRole("tab", { name: "动态" }).click();
    await page.waitForFunction(() => document.querySelector('[data-tab-id="activity"] [role="tab"]')?.getAttribute("aria-selected") === "true");
    await page.mouse.move(1, 1);
    await waitForNoHover(page);
    const scroller = page.locator('[role="group"][aria-label="面板操作"] > [data-tab-scroller]');
    const memberTitleRight = member.text.right - rest.scroller.left + rest.scroller.scrollLeft;
    const memberCloseLeft = member.close.left - rest.scroller.left + rest.scroller.scrollLeft;
    const scrollCases = [
      {
        name: "partial-title",
        scrollLeft: memberTitleRight - 4,
        checkText: (width) => width > 0 && width <= 4.5,
        description: "tiny clipped title (~4px)",
      },
      {
        name: "fully-clipped-title",
        scrollLeft: memberCloseLeft - 1,
        checkText: (width) => width <= 0.5,
        description: "fully clipped title",
      },
    ];
    const maxScroll = Math.max(0, rest.scroller.scrollWidth - rest.scroller.clientWidth);
    for (const clipCase of scrollCases) {
      const { name, scrollLeft } = clipCase;
      assert.ok(scrollLeft > 0 && scrollLeft <= maxScroll, `${label}/${name}: derived scrollLeft ${scrollLeft} outside scroll range 0..${maxScroll}`);
      await scroller.evaluate((el, value) => { el.scrollLeft = value; }, scrollLeft);
      await page.waitForTimeout(180);
      const scrolled = await page.evaluate(readLayout);
      assert.ok(Math.abs(scrolled.scroller.scrollLeft - scrollLeft) <= 1, `${label}/${name}: scrollLeft ${scrollLeft} clamped to ${scrolled.scroller.scrollLeft}`);
      const clippedMember = tabOf(scrolled, "成员");
      assert.equal(clippedMember.labelFullyVisible, false, `${label}/${name}: 成员 title should be clipped`);
      assert.ok(clipCase.checkText(clippedMember.textVisibleWidth), `${label}/${name}: expected ${clipCase.description}, got ${clippedMember.textVisibleWidth}px`);
      assert.ok(clippedMember.closeVisibleWidth >= 15.5, `${label}/${name}: close should be geometrically visible to exercise orphan risk (${clippedMember.closeVisibleWidth}px)`);
      assert.equal(clippedMember.closePointerEvents, "none", `${label}/${name}: clipped-title close must be non-interactive`);
      const sliverPoint = { x: scrolled.scroller.left + 12, y: scrolled.scroller.top + scrolled.scroller.height / 2 };
      const closeCenter = { x: clippedMember.close.left + clippedMember.close.width / 2, y: clippedMember.close.top + clippedMember.close.height / 2 };
      assert.ok(closeCenter.x >= scrolled.scroller.left && closeCenter.x <= scrolled.scroller.right, `${label}/${name}: close center should be inside scroller for orphan risk`);
      const pointRest = await inspectPoint(page, sliverPoint);
      assert.equal(pointRest.inClose, false, `${label}/${name}: scroller-left+12 must not hit clipped close: ${JSON.stringify(pointRest)}`);
      await page.mouse.move(sliverPoint.x, sliverPoint.y);
      await page.waitForTimeout(250);
      const hovered = await page.evaluate(readLayout);
      assert.equal(tabOf(hovered, "成员").closeOpacity, "0", `${label}/${name}: clipped close must stay hidden on hover`);
      await page.mouse.click(sliverPoint.x, sliverPoint.y);
      await page.waitForTimeout(200);
      after = await page.evaluate(readLayout);
      assert.equal(after.tabs.length, 6, `${label}/${name}: clicking clipped-title point must not close 成员`);
      assert.equal(after.activeTabId, "activity", `${label}/${name}: clicking clipped-title point must not change active tab`);
      await page.evaluate(() => {
        document.querySelector('[data-tab-id="members"] button[aria-label^="隐藏 "]').click();
      });
      await page.waitForTimeout(120);
      after = await page.evaluate(readLayout);
      assert.equal(after.tabs.length, 6, `${label}/${name}: programmatic click on transparent clipped close must not close 成员`);
      assert.equal(after.activeTabId, "activity", `${label}/${name}: programmatic clipped close must not change active tab`);
    }

    // Scrolling back restores the clipped tab's close entry; the active tab close stays reachable while scrolled.
    await scroller.evaluate((el) => { el.scrollLeft = 0; });
    await page.waitForTimeout(180);
    const restored = await page.evaluate(readLayout);
    assert.equal(tabOf(restored, "成员").labelFullyVisible, true, `${label}/scroll back: 成员 title should be visible again`);
    assert.notEqual(tabOf(restored, "成员").closePointerEvents, "none", `${label}/scroll back: 成员 close should be interactive again`);
    await strip.getByRole("tab", { name: "成员" }).hover();
    await waitForHover(page, "members");
    await page.mouse.move(1, 1);
    await waitForNoHover(page);
    await strip.getByRole("tab", { name: "动态" }).hover();
    await waitForHover(page, "activity");
    await strip.getByRole("button", { name: "隐藏 动态" }).click();
    await strip.getByRole("tab", { name: "动态" }).waitFor({ state: "detached" });
    after = await page.evaluate(readLayout);
    assert.equal(after.tabs.length, 5, `${label}: active close entry should still close 动态`);
    assert.equal(after.activeTabId, "members", `${label}: hiding active 动态 should restore the previously visited 成员`);
    assert.deepEqual(errors, [], `${label}: page errors`);
    console.log(`PASS ${label}: rest coordinate switches 成员 without closing; partial/fully-clipped orphan close hidden and inert; active close reachable`);
  } finally {
    await context.close();
  }
}

async function verifyKeyboardClosePath(browser, port, width, theme) {
  const label = `${width}/${theme}/keyboard-close`;
  const { context, page, strip, errors } = await openSpace(browser, port, width, theme, true);
  try {
    const dynamicBox = await strip.getByRole("tab", { name: "动态" }).boundingBox();
    await page.mouse.click(dynamicBox.x + dynamicBox.width / 2, dynamicBox.y + dynamicBox.height / 2);
    await page.waitForTimeout(100);
    let reached = null;
    for (let press = 1; press <= 10; press++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(70);
      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        const strip = document.querySelector('[role="group"][aria-label="面板操作"]');
        const scroller = strip?.querySelector("[data-tab-scroller]");
        const rect = el?.getBoundingClientRect();
        const scrollerRect = scroller?.getBoundingClientRect();
        return {
          label: el?.getAttribute("aria-label") ?? null,
          inStrip: Boolean(el && strip && strip.contains(el)),
          inMenu: Boolean(el?.closest?.('[role="menu"]')),
          focusVisible: el?.matches?.(":focus-visible") ?? false,
          outlineStyle: el ? getComputedStyle(el).outlineStyle : null,
          visible: Boolean(rect && scrollerRect && rect.left >= scrollerRect.left - 0.5 && rect.right <= scrollerRect.right + 0.5),
          scrollLeft: scroller?.scrollLeft ?? null,
        };
      });
      if (focused.label === "隐藏 指令" && focused.inStrip && !focused.inMenu) {
        reached = { press, ...focused };
        break;
      }
    }
    assert.ok(reached, `${label}: main tab strip should reach 「隐藏 指令」 by repeated Tab`);
    assert.ok(reached.press <= 8, `${label}: close 指令 unreachable quickly (${reached.press} presses)`);
    assert.equal(reached.visible, true, `${label}: focused close 指令 should be fully visible`);
    assert.equal(reached.focusVisible, true, `${label}: focused close 指令 should be focus-visible`);
    assert.notEqual(reached.outlineStyle, "none", `${label}: focused close 指令 outline missing`);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector('[data-tab-id="instructions"]'));
    const after = await page.evaluate(readLayout);
    assert.equal(after.tabs.length, 5, `${label}: Enter should close only 指令`);
    assert.equal(after.tabs.some((tab) => tab.id === "instructions"), false, `${label}: 指令 still open`);
    assert.equal(after.activeTabId, "activity", `${label}: closing 指令 should keep 动态 active`);
    assert.deepEqual(errors, [], `${label}: page errors`);
    console.log(`PASS ${label}: reached close 指令 on Tab ${reached.press}, visible/focus-visible, Enter closed only it`);
  } finally {
    await context.close();
  }
}

async function readKeyboardFocus(page) {
  return page.evaluate(() => {
    const round = (value) => Math.round(value * 100) / 100;
    const el = document.activeElement;
    const strip = document.querySelector('[role="group"][aria-label="面板操作"]');
    const scroller = strip?.querySelector("[data-tab-scroller]");
    const scrollerRect = scroller?.getBoundingClientRect();
    const group = el?.closest?.("[data-tab-id]");
    const close = group?.querySelector('button[aria-label^="隐藏 "]');
    const rect = el?.getBoundingClientRect();
    const groupRect = group?.getBoundingClientRect();
    const closeRect = close?.getBoundingClientRect();
    const style = el ? getComputedStyle(el) : null;
    const within = (box) => Boolean(box && scrollerRect)
      && box.left >= scrollerRect.left - 0.5 && box.right <= scrollerRect.right + 0.5;
    const hitClose = close && closeRect
      ? document.elementFromPoint(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2)
      : null;
    return {
      tag: el?.tagName ?? null,
      role: el?.getAttribute("role") ?? null,
      text: (el?.textContent ?? "").trim(),
      ariaLabel: el?.getAttribute("aria-label") ?? null,
      focusVisible: el?.matches?.(":focus-visible") ?? false,
      outlineStyle: style?.outlineStyle ?? null,
      visible: within(rect),
      groupVisible: within(groupRect),
      scrollLeft: scroller?.scrollLeft ?? null,
      activeTabId: strip?.querySelector('[role="tab"][aria-selected="true"]')?.closest("[data-tab-id]")?.dataset.tabId ?? null,
      close: close && closeRect ? {
        width: round(closeRect.width),
        height: round(closeRect.height),
        visible: within(closeRect),
        opacity: getComputedStyle(close).opacity,
        pointerEvents: getComputedStyle(close).pointerEvents,
        hit: Boolean(hitClose && (close === hitClose || close.contains(hitClose))),
      } : null,
    };
  });
}

async function verifyKeyboardFocusScroll(browser, port, width, theme) {
  const label = `${width}/${theme}/focus-scroll`;
  const { context, page, strip, errors } = await openSpace(browser, port, width, theme, true);
  try {
    // Reproduce the reported path with a real mouse click on 动态, then real Tab presses (no hover/locator pre-scroll).
    const dynamicBox = await strip.getByRole("tab", { name: "动态" }).boundingBox();
    await page.mouse.click(dynamicBox.x + dynamicBox.width / 2, dynamicBox.y + dynamicBox.height / 2);
    await page.waitForFunction(() => document.activeElement?.textContent === "动态");
    await page.waitForTimeout(80);

    // Tab 1: 动态 close button.
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "隐藏 动态");
    await page.waitForTimeout(220);
    const tab1 = await readKeyboardFocus(page);
    assert.equal(tab1.close.opacity, "1", `${label}/Tab1: close 动态 opacity`);
    assert.equal(tab1.focusVisible, true, `${label}/Tab1: close 动态 focus-visible`);
    assert.notEqual(tab1.outlineStyle, "none", `${label}/Tab1: close 动态 outline missing`);
    assert.equal(tab1.visible, true, `${label}/Tab1: close 动态 clipped`);
    assert.equal(tab1.close.hit, true, `${label}/Tab1: close 动态 hit target`);
    assert.equal(tab1.activeTabId, "activity", `${label}/Tab1: Tab changed active tab`);

    // Tab 2: 统计 label — must scroll the whole item in and reveal both title/focus ring and its 16px close button.
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => {
      const active = document.activeElement;
      const stats = document.querySelector('[data-tab-id="stats"] [role="tab"]');
      return active === stats && active?.matches(":focus-visible");
    });
    await page.waitForTimeout(220);
    const tab2 = await readKeyboardFocus(page);
    assert.equal(tab2.role, "tab", `${label}/Tab2: expected tab label`);
    assert.equal(tab2.text, "统计", `${label}/Tab2: expected 统计 label`);
    assert.equal(tab2.focusVisible, true, `${label}/Tab2: label focus-visible`);
    assert.notEqual(tab2.outlineStyle, "none", `${label}/Tab2: label outline missing`);
    assert.equal(tab2.visible, true, `${label}/Tab2: label clipped after Tab focus (scrollLeft ${tab2.scrollLeft})`);
    assert.equal(tab2.groupVisible, true, `${label}/Tab2: whole tab group should be scrolled into view`);
    assert.equal(tab2.close.width, 16, `${label}/Tab2: close width`);
    assert.equal(tab2.close.height, 16, `${label}/Tab2: close height`);
    assert.equal(tab2.close.visible, true, `${label}/Tab2: close not visible beside focused label`);
    assert.equal(tab2.close.opacity, "1", `${label}/Tab2: close not shown beside focused label`);
    assert.equal(tab2.close.pointerEvents, "auto", `${label}/Tab2: close not clickable beside focused label`);
    assert.equal(tab2.close.hit, true, `${label}/Tab2: close center hit`);
    assert.equal(tab2.activeTabId, "activity", `${label}/Tab2: Tab changed active tab`);

    // Tab 3: 统计 close button remains visible, reachable and focus-visible.
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "隐藏 统计" && document.activeElement?.matches(":focus-visible"));
    await page.waitForTimeout(220);
    const tab3 = await readKeyboardFocus(page);
    assert.equal(tab3.ariaLabel, "隐藏 统计", `${label}/Tab3: expected close 统计`);
    assert.equal(tab3.focusVisible, true, `${label}/Tab3: close focus-visible`);
    assert.notEqual(tab3.outlineStyle, "none", `${label}/Tab3: close outline missing`);
    assert.equal(tab3.visible, true, `${label}/Tab3: close clipped`);
    assert.equal(tab3.close.opacity, "1", `${label}/Tab3: close opacity`);
    assert.equal(tab3.close.hit, true, `${label}/Tab3: close center hit`);
    assert.equal(tab3.activeTabId, "activity", `${label}/Tab3: Tab changed active tab`);

    // Shift+Tab back to 统计 label, then move to the far end and Shift+Tab in reverse to a clipped earlier title.
    await page.keyboard.press("Shift+Tab");
    await page.waitForFunction(() => document.activeElement === document.querySelector('[data-tab-id="stats"] [role="tab"]') && document.activeElement?.matches(":focus-visible"));
    const reverseStats = await readKeyboardFocus(page);
    assert.equal(reverseStats.visible, true, `${label}/Shift+Tab: 统计 label clipped`);
    assert.equal(reverseStats.close.visible, true, `${label}/Shift+Tab: 统计 close hidden`);
    assert.equal(reverseStats.close.opacity, "1", `${label}/Shift+Tab: 统计 close hidden`);
    assert.equal(reverseStats.activeTabId, "activity", `${label}/Shift+Tab: selection changed`);

    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "隐藏 指令");
    let reverseMember = null;
    let reachedMember = false;
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Shift+Tab");
      await page.waitForTimeout(50);
      const focus = await readKeyboardFocus(page);
      if (focus.role === "tab" && focus.text === "成员") {
        reachedMember = true;
        break;
      }
    }
    assert.ok(reachedMember, `${label}/Shift+Tab: could not reach 成员 title in reverse`);
    await page.waitForTimeout(220);
    reverseMember = await readKeyboardFocus(page);
    assert.equal(reverseMember.focusVisible, true, `${label}/Shift+Tab: 成员 label focus-visible`);
    assert.notEqual(reverseMember.outlineStyle, "none", `${label}/Shift+Tab: 成员 outline missing`);
    assert.equal(reverseMember.visible, true, `${label}/Shift+Tab: 成员 label clipped in reverse (scrollLeft ${reverseMember.scrollLeft})`);
    assert.equal(reverseMember.groupVisible, true, `${label}/Shift+Tab: 成员 group clipped in reverse`);
    assert.equal(reverseMember.close.width, 16, `${label}/Shift+Tab: 成员 close width`);
    assert.equal(reverseMember.close.visible, true, `${label}/Shift+Tab: 成员 close clipped in reverse`);
    assert.equal(reverseMember.close.opacity, "1", `${label}/Shift+Tab: 成员 close hidden in reverse`);
    assert.equal(reverseMember.close.pointerEvents, "auto", `${label}/Shift+Tab: 成员 close disabled in reverse`);
    assert.equal(reverseMember.activeTabId, "activity", `${label}/Shift+Tab: selection changed in reverse`);
    assert.deepEqual(errors, [], `${label}: page errors`);
    console.log(`PASS ${label}: Tabs 1-3 keep title/focus and 16px close visible; Shift+Tab restores 统计 and scrolls 成员 in`);
  } finally {
    await context.close();
  }
}

// Chromium checks the CSS contract and DOM targets. Native window movement needs Electron.
async function verifyWindowChrome(page, expectedHandles = 2) {
  const regions = await page.evaluate(() => {
    const region = (element) => getComputedStyle(element).webkitAppRegion;
    const columns = [".chrome-left", ".chrome-center", ".chrome-right", ".chrome-right-actions"];
    const controls = document.querySelectorAll('.window-chrome-bar button, [aria-label="面板操作"] [data-tab-id]');
    const strips = document.querySelectorAll("[data-tab-scroller], .chrome-center .overflow-x-auto");
    const scrolling = [...strips].filter((strip) => strip.clientWidth && strip.scrollWidth > strip.clientWidth + 1);
    const handles = document.querySelectorAll('[role="separator"][aria-orientation="vertical"]');
    return {
      columns: columns.map((selector) => region(document.querySelector(selector))),
      draggableControls: [...controls].filter((control) => {
        const target = scrolling.find((strip) => strip.contains(control)) ?? control;
        return region(target) !== "no-drag";
      }).map((control) => control.textContent),
      // Electron uses unclipped rectangles, including the invisible part of a partially scrolled tab.
      offscreenRegions: scrolling.some((strip) => [...strip.querySelectorAll("*")].some((el) => region(el) !== "none")),
      handles: [...handles].map((handle) => {
        const box = handle.getBoundingClientRect();
        return [region(handle), handle.contains(document.elementFromPoint(box.x + box.width / 2, 5))];
      }),
    };
  });
  assert.deepEqual(regions.columns, ["drag", "drag", "drag", "drag"], "all three chrome columns and the right margin must allow window drag");
  assert.ok(!regions.offscreenRegions, "clipped tabs must not block window drag beyond their scroller");
  assert.deepEqual(regions.draggableControls, [], "buttons and panel tabs must keep their pointer events");
  assert.deepEqual(regions.handles, Array(expectedHandles).fill(["no-drag", true]), "resize handles stay reachable at the top");
}

async function verifyScrolledChrome(page, handles) {
  const strip = page.locator("[data-tab-scroller]");
  for (const end of [false, true, false]) {
    const offset = await strip.evaluate((el, end) => {
      el.scrollLeft = end ? el.scrollWidth : 0;
      return el.scrollLeft;
    }, end);
    assert.equal(offset > 0, end, "six tabs should scroll to the end and back");
    await verifyWindowChrome(page, handles);
  }
}

async function verifyOrdinaryRightPanel(browser, port) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, locale: "zh-CN", colorScheme: "light" });
  await context.addInitScript(() => {
    localStorage.setItem("actspace.appearance.v1", JSON.stringify({ version: 1, theme: "light" }));
    localStorage.setItem("actspace.workbench.layout.v1", JSON.stringify({ leftMode: "expanded", leftWidth: 260, rightWidth: 530 }));
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`http://127.0.0.1:${port}/?mock=long-session`, { timeout: 60000 });
    await page.getByRole("button", { name: "关闭插件提示" }).click({ timeout: 1500 }).catch(() => {});
    await page.getByRole("button", { name: "打开面板" }).click();
    const strip = page.getByRole("group", { name: "面板操作" });
    await strip.waitFor({ timeout: 15000 });
    await page.getByRole("navigation", { name: "可添加的面板" }).getByRole("button", { name: "上下文", exact: true }).click();
    await strip.getByRole("tablist", { name: "右侧面板" }).waitFor({ state: "attached" });
    await strip.getByRole("tab", { name: "上下文" }).waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "添加面板" }).click();
    await page.getByRole("menuitem", { name: "MD 文档" }).click();
    await strip.getByRole("tab", { name: "MD 文档" }).waitFor({ timeout: 8000 });
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => [...document.querySelectorAll('[role="group"][aria-label="面板操作"] button[aria-label^="关闭"]')].every((close) => getComputedStyle(close).opacity === "0"));
    const readOrdinary = () => page.evaluate(() => {
      const round = (value) => Math.round(value * 100) / 100;
      const rect = (element) => {
        const box = element.getBoundingClientRect();
        return { left: round(box.left), right: round(box.right), top: round(box.top), bottom: round(box.bottom), width: round(box.width), height: round(box.height) };
      };
      const strip = document.querySelector('[role="group"][aria-label="面板操作"]');
      const scroller = strip.querySelector("[data-tab-scroller]");
      const scrollerRect = scroller.getBoundingClientRect();
      const tabs = [...strip.querySelectorAll("[data-tab-id]")].map((group) => {
        const tab = group.querySelector('[role="tab"]');
        const close = group.querySelector('button[aria-label^="关闭"], button[aria-label^="收起"]');
        const range = document.createRange();
        range.selectNodeContents(tab);
        const textBox = range.getBoundingClientRect();
        const groupRect = rect(group);
        const closeRect = rect(close);
        const groupStyle = getComputedStyle(group);
        const closeStyle = getComputedStyle(close);
        return {
          label: tab.textContent,
          group: { ...groupRect, normalizedLeft: round(groupRect.left - scrollerRect.left + scroller.scrollLeft) },
          textToClose: round(closeRect.left - textBox.right),
          paddingRight: groupStyle.paddingRight,
          closePosition: closeStyle.position,
          closeOpacity: closeStyle.opacity,
          className: group.className,
        };
      });
      return { tabs };
    });
    await verifyWindowChrome(page);
    const rest = await readOrdinary();
    assert.equal(rest.tabs.length, 2, "ordinary right panel: expected two tabs");
    for (const tab of rest.tabs) {
      assert.equal(tab.paddingRight, "6px", `ordinary right panel / ${tab.label}: padding-right changed`);
      assert.equal(tab.closePosition, "static", `ordinary right panel / ${tab.label}: close position changed`);
      near(tab.textToClose, 10, 0.05, `ordinary right panel / ${tab.label}: text-to-close gap changed`);
      assert.ok(!tab.className.includes("pr-6"), `ordinary right panel / ${tab.label}: floating layout leaked into ordinary tabs`);
    }
    await strip.getByRole("tab", { name: "上下文" }).hover();
    await page.waitForFunction(() => [...document.querySelectorAll('[role="group"][aria-label="面板操作"] button[aria-label^="关闭"]')].some((close) => getComputedStyle(close).opacity === "1"));
    const hovered = await readOrdinary();
    assert.deepEqual(hovered.tabs.map((tab) => tab.group), rest.tabs.map((tab) => tab.group), "ordinary right panel: hover moved tabs");
    assert.ok(hovered.tabs.some((tab) => tab.closeOpacity === "1"), "ordinary right panel: hover did not reveal close");
    assert.deepEqual(errors, [], "ordinary right panel: page errors");
    console.log("PASS ordinary right panel: non-floating tabs keep 6px padding-right, static close and 10px gap with stable hover");
  } finally {
    await context.close();
  }
}

let browser;
const failures = [];
try {
  await server.listen();
  const port = server.httpServer.address().port;
  browser = await chromium.launch({ channel: "chrome" });
  const run = async (label, fn) => {
    try {
      await fn();
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      console.error(`FAIL ${label}: ${error.message}`);
    }
  };

  await run("space-window-chrome", async () => {
    const { context, page } = await openSpace(browser, port, 390, "light", false);
    try {
      await page.setViewportSize({ width: 1440, height: 760 });
      await page.getByRole("tab", { name: "成员" }).click();
      await verifyWindowChrome(page);
      const handle = page.getByRole("separator", { name: "调整预览面板宽度" });
      const box = await handle.boundingBox();
      const x = box.x + box.width / 2;
      await page.mouse.move(x, 5);
      await page.mouse.down();
      await page.mouse.move(x + 70, 5, { steps: 6 });
      await page.mouse.up();
      await page.getByRole("button", { name: "所有标签页" }).waitFor();
      assert.equal(await handle.getAttribute("aria-valuenow"), "320");
      await verifyScrolledChrome(page, 2);
      await page.getByRole("button", { name: "收起会话侧栏" }).click();
      await verifyWindowChrome(page, 1);
      await page.getByRole("button", { name: "关闭面板", exact: true }).click();
      await verifyWindowChrome(page, 0);
      // Match the macOS window controls inset from main.tsx. Without it, Linux has 70px
      // more room and all six tabs fit at 480px, so there is no overflow menu to exercise.
      await page.evaluate(() => document.documentElement.classList.add("mac-window-controls"));
      await page.setViewportSize({ width: 480, height: 760 });
      await page.getByRole("button", { name: "打开面板", exact: true }).click();
      await page.locator('[data-compact-panel-open="true"]').waitFor();
      await page.getByRole("button", { name: "所有标签页" }).waitFor();
      await verifyScrolledChrome(page, 0);
      await page.getByRole("tab", { name: "成员" }).click();
      await page.getByRole("button", { name: "所有标签页" }).click();
      await page.getByRole("menuitemradio", { name: "指令" }).click();
      await page.waitForFunction(() => document.querySelector("[data-tab-scroller]").scrollLeft > 0);
      await verifyWindowChrome(page, 0);
      await page.getByRole("button", { name: "关闭面板", exact: true }).click();
      await page.evaluate(async () => {
        const { viewActions } = await import("/src/renderer/components/space/model/view-store.ts");
        for (const member of ["agt_fe", "agt_te", "agt_be"]) viewActions.openTab("spc_checkout", member);
      });
      await page.locator(".chrome-center .overflow-x-auto").evaluate((strip) => {
        if (strip.scrollWidth <= strip.clientWidth) throw new Error("expected overflowing member tabs");
      });
      await verifyWindowChrome(page, 0);
      console.log("PASS Space window chrome: drag regions, controls, split handles and overflowing tabs");
    } finally {
      await context.close();
    }
  });

  // Measure real text metrics once per theme, then derive critical widths from text/button/viewport geometry.
  const metricsByTheme = {};
  for (const theme of THEMES) {
    metricsByTheme[theme] = await probeMetrics(browser, port, theme);
    const metrics = metricsByTheme[theme];
    const regularFirst = regularFirstPanelWidth(metrics);
    const badgeBoundary = overflowBoundary(metrics, true);
    const plainBoundary = overflowBoundary(metrics, false);
    const sizes = Object.entries(metrics.textWidths).map(([key, value]) => `${key}:${value.toFixed(2)}`).join(" ");
    console.log(`METRICS ${theme}: shellDelta=${metrics.shellDelta}px ${sizes}; regularFirst=${regularFirst}; overflowBoundary(badge)=${badgeBoundary} plain=${plainBoundary}`);
  }

  // Full interaction coverage on fixed widths: these product contracts never follow measured font/shell changes.
  for (const theme of THEMES) for (const width of FULL_WIDTHS) await run(`${width}/${theme}`, () => verifyFullCase(browser, port, width, theme, true, metricsByTheme[theme], FIXED_LAYOUT[width]));
  for (const theme of THEMES) await run(`390/${theme}/plain`, () => verifyFullCase(browser, port, 390, theme, false, metricsByTheme[theme], FIXED_LAYOUT[390]));

  // Critical widths derived from measured geometry (±1 around the first non-overflow panel width and compact/regular switch).
  for (const theme of THEMES) {
    const metrics = metricsByTheme[theme];
    const regularFirst = regularFirstPanelWidth(metrics);
    const badgeBoundary = overflowBoundary(metrics, true);
    const plainBoundary = overflowBoundary(metrics, false);
    const badgeWidths = [...new Set([badgeBoundary - 1, badgeBoundary, badgeBoundary + 1, regularFirst - 1, regularFirst, regularFirst + 1])].sort((a, b) => a - b);
    const plainWidths = [...new Set([plainBoundary - 1, plainBoundary, plainBoundary + 1, regularFirst - 1, regularFirst, regularFirst + 1, 530])].sort((a, b) => a - b);
    for (const width of badgeWidths) await run(`${width}/${theme}/layout`, () => verifyLayoutOnlyCase(browser, port, width, theme, true, metrics));
    for (const width of plainWidths) await run(`${width}/${theme}/plain/layout`, () => verifyLayoutOnlyCase(browser, port, width, theme, false, metrics));
  }

  // Clipped-title orphan close regression and real-click coordinates.
  for (const theme of THEMES) await run(`320/${theme}/clip`, () => verifyCoordinateAndScrollClip(browser, port, theme));
  // Main-strip keyboard close path stays reachable.
  for (const theme of THEMES) for (const width of [320, 390]) await run(`${width}/${theme}/keyboard-close`, () => verifyKeyboardClosePath(browser, port, width, theme));
  // Real Tab / Shift+Tab focus scrolling for floating tabs (including the 320px 4px-visible 统计 case).
  for (const theme of THEMES) for (const width of [320, 390]) await run(`${width}/${theme}/focus-scroll`, () => verifyKeyboardFocusScroll(browser, port, width, theme));
  // Shared component side effects on the ordinary non-floating right panel.
  await run("ordinary-right-panel", () => verifyOrdinaryRightPanel(browser, port));
} finally {
  await browser?.close();
  await server.close();
}
if (failures.length > 0) {
  throw new Error(`${failures.length} case(s) failed:\n${failures.join("\n")}`);
}
