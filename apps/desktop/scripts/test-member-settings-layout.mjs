/**
 * Real Chromium layout regression for the member settings config summary; no IPC, application data, or Provider.
 * jsdom does no layout, so wrapping and overflow can only be measured here:
 *  - the two labels stay on one line and the two values start at the same x;
 *  - a long unbroken context file or bundle name wraps inside its value column instead of widening the dialog;
 *  - a wrapped bundle chip grows with its text (no clipped or overlapping lines) and single-line chips keep 20px height.
 */
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = "/__member-settings-layout.js";
const source = `
import React from "react";
import { createRoot } from "react-dom/client";
import { MemberSettingsDialog } from "/src/renderer/components/space/dialogs/MemberSettingsDialog.tsx";
import { TooltipProvider } from "/src/renderer/components/ui/Tooltip.tsx";
import { createMockBridge } from "/src/renderer/mock/create-mock-bridge.ts";
import { installBridge } from "/src/renderer/api/bridge.ts";
import "/src/renderer/styles/index.css";
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const config = JSON.parse(params.get("config"));
const agent = { schemaVersion: 1, id: "agt_fixture", name: "后端 Agent", description: "", avatar: 1, model: null, scope: "global", origin: "user", createdAt: "2026-12-01T00:00:00.000Z" };
const handle = createMockBridge({
  scenario: "space",
  handlers: { agents: { detail: async () => ({ ok: true, value: { agent, config, spaces: [], recentSessions: [] } }) } },
});
installBridge(handle.bridge);
const member = { agentId: agent.id, name: agent.name, description: "", avatar: 1, local: true, joinedAt: "2026-12-01T00:00:00.000Z" };
function Fixture() {
  return React.createElement(TooltipProvider, null,
    React.createElement(MemberSettingsDialog, { open: true, onOpenChange: () => {}, member }));
}
createRoot(document.getElementById("root")).render(React.createElement(Fixture));`;
const server = await createServer({
  root: desktop, configFile: resolve(desktop, "vite.config.mts"),
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  plugins: [{
    name: "member-settings-layout-fixture",
    resolveId(id) { if (id === entry) return entry; },
    load(id) { if (id === entry) return source; },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url.split("?")[0] !== "/__member-settings-layout") return next();
        try {
          const html = await vite.transformIndexHtml(req.url, `<div id="root"></div><script type="module" src="${entry}"></script>`);
          res.setHeader("Content-Type", "text/html"); res.end(html);
        } catch (error) { next(error); }
      });
    },
  }],
});

const longFile = (length) => `${"a".repeat(length - 3)}.md`;
const cases = [
  { name: "normal", bundles: ["文件读写", "终端"], contextFiles: ["AGENTS.md"] },
  { name: "long-file-48", bundles: ["文件读写", "终端"], contextFiles: [longFile(48)] },
  { name: "long-file-83", bundles: ["文件读写", "终端"], contextFiles: [longFile(83)] },
  { name: "long-bundle-55", bundles: ["b".repeat(55)], contextFiles: ["AGENTS.md"] },
  {
    name: "many-bundles",
    bundles: ["文件读写", "终端", "出周报", "图片处理", "搜索", "数据库", "测试", "部署", "日志", "监控", "文档", "代码审查", "翻译", "排版", "通知"],
    contextFiles: ["AGENTS.md", "先说结论.md", "周报格式.md"],
  },
];

function readLayout() {
  const dialog = document.querySelector('[role="dialog"]');
  const summary = [...dialog.querySelectorAll("div")].find((el) => el.className.includes("grid-cols-[max-content"));
  const children = [...summary.children];
  const rectOf = (el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
  };
  const textRectsOf = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }));
  };
  const labels = children.filter((_, index) => index % 2 === 0);
  const cells = children.filter((_, index) => index % 2 === 1);
  return {
    viewport: { width: innerWidth, height: innerHeight },
    dialog: { ...rectOf(dialog), clientWidth: dialog.clientWidth, scrollWidth: dialog.scrollWidth },
    summary: { ...rectOf(summary), clientWidth: summary.clientWidth, scrollWidth: summary.scrollWidth },
    labels: labels.map((label) => ({ text: label.textContent, rect: rectOf(label), textRects: textRectsOf(label) })),
    cells: cells.map((cell) => ({ rect: rectOf(cell), clientWidth: cell.clientWidth, scrollWidth: cell.scrollWidth })),
    items: cells.map((cell) => [...cell.children].map((child) => ({
      tag: child.tagName.toLowerCase(), text: child.textContent, rect: rectOf(child),
      clientWidth: child.clientWidth, scrollWidth: child.scrollWidth, clientHeight: child.clientHeight, scrollHeight: child.scrollHeight,
      textRects: textRectsOf(child),
    }))),
  };
}

function assertLayout(label, layout, item) {
  const { viewport, dialog, summary, labels, cells, items } = layout;
  // 弹窗宽度不因长名字变宽，也没有横向溢出。
  assert.equal(Math.round(dialog.width), Math.min(460, viewport.width - 40), `${label}: dialog width changed: ${JSON.stringify(dialog)}`);
  assert.equal(dialog.scrollWidth, dialog.clientWidth, `${label}: dialog overflows horizontally: ${JSON.stringify(dialog)}`);
  assert.equal(summary.scrollWidth, summary.clientWidth, `${label}: config summary overflows horizontally: ${JSON.stringify(summary)}`);
  // 两个标签各占一行，左缘相同；两行的值从同一列起点开始，都在配置区内。
  assert.deepEqual(labels.map((label) => label.text), ["插件包", "context 文件"], `${label}: unexpected labels`);
  for (const entry of labels) {
    const tops = new Set(entry.textRects.map((rect) => Math.round(rect.top)));
    assert.equal(tops.size, 1, `${label}: label wraps: ${JSON.stringify(entry)}`);
  }
  assert.equal(Math.round(labels[0].rect.left * 100), Math.round(labels[1].rect.left * 100), `${label}: labels not in one column`);
  assert.equal(Math.round(cells[0].rect.left * 100), Math.round(cells[1].rect.left * 100), `${label}: value columns not aligned`);
  for (const cell of cells) {
    assert.equal(cell.scrollWidth, cell.clientWidth, `${label}: value column overflows: ${JSON.stringify(cell)}`);
    assert.ok(cell.rect.right <= summary.right + 0.5, `${label}: value column passes summary right edge: ${JSON.stringify({ cell, summary })}`);
  }
  // 每个子项都缩在值列里；文字按行断在值列内，折行后的 chip 跟着变高，内容不被裁掉也不重叠。
  for (const cellItems of items) for (const entry of cellItems) {
    assert.ok(entry.rect.right <= summary.right + 0.5, `${label}: ${entry.tag} passes right edge: ${JSON.stringify(entry)}`);
    assert.ok(entry.scrollWidth <= entry.clientWidth, `${label}: ${entry.tag} scrolls horizontally: ${JSON.stringify(entry)}`);
    assert.ok(entry.scrollHeight <= entry.clientHeight, `${label}: ${entry.tag} clips vertically: ${JSON.stringify(entry)}`);
    const lines = [...entry.textRects].sort((a, b) => a.top - b.top);
    assert.ok(lines.length > 0, `${label}: ${entry.tag} has no text`);
    for (const rect of lines) {
      assert.ok(rect.right <= summary.right + 0.5, `${label}: text passes right edge: ${JSON.stringify({ entry, rect })}`);
      assert.ok(rect.top >= entry.rect.top - 0.5 && rect.bottom <= entry.rect.bottom + 0.5, `${label}: text clipped by ${entry.tag}: ${JSON.stringify({ entry, rect })}`);
    }
    const distinctTops = new Set(lines.map((rect) => Math.round(rect.top * 100)));
    for (let index = 1; index < lines.length; index++) {
      assert.ok(lines[index].top >= lines[index - 1].bottom - 0.5, `${label}: lines overlap in ${entry.tag}: ${JSON.stringify(entry)}`);
    }
    if (entry.tag === "span") {
      const expectedHeight = distinctTops.size === 1 ? 20 : 16 * distinctTops.size + 4;
      assert.ok(entry.rect.height >= expectedHeight - 0.5, `${label}: chip height ${entry.rect.height} does not fit ${distinctTops.size} line(s): ${JSON.stringify(entry)}`);
    }
  }
  // 针对这组数据的额外检查：长主题名折行；长插件名变高；普通 chip 仍保持 20px、多枚 chip 仍会分行。
  if (item.name === "long-bundle-55") {
    const chip = items[0][0];
    assert.equal(new Set(chip.textRects.map((rect) => Math.round(rect.top))).size, 2, `${label}: long bundle name did not wrap: ${JSON.stringify(chip)}`);
    assert.ok(chip.rect.height > 20, `${label}: wrapped chip did not grow: ${JSON.stringify(chip)}`);
  }
  if (item.name === "normal") {
    for (const chip of items[0]) assert.equal(Math.round(chip.rect.height), 20, `${label}: single-line chip height changed: ${JSON.stringify(chip)}`);
  }
  if (item.name === "many-bundles") {
    assert.equal(items[0].length, 15, `${label}: expected 15 bundle chips`);
    const rows = new Set(items[0].map((chip) => Math.round(chip.rect.top)));
    assert.ok(rows.size > 1, `${label}: chips did not wrap across lines`);
  }
}

let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" });
  for (const width of [480, 1280]) for (const theme of ["light", "dark"]) for (const item of cases) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const config = encodeURIComponent(JSON.stringify({ bundles: item.bundles, contextFiles: item.contextFiles }));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__member-settings-layout?theme=${theme}&config=${config}&pushes=off`);
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.textContent?.includes("context 文件"), undefined, { timeout: 15000 });
    const layout = await page.evaluate(readLayout);
    const label = `${item.name}/${width}/${theme}`;
    assertLayout(label, layout, item);
    console.log(`PASS ${label}: dialog ${Math.round(layout.dialog.width)}px, overflow ${layout.dialog.scrollWidth - layout.dialog.clientWidth}px, labels 1 line, values at ${layout.cells.map((cell) => Math.round(cell.rect.left * 100) / 100).join("/")}`);
    await page.close();
  }
} finally {
  await browser?.close(); await server.close();
}
