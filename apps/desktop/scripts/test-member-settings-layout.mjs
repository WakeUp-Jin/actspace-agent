/**
 * Real Chromium layout regression for the member surfaces; no IPC, application data, or Provider.
 * jsdom does no layout, so wrapping and overflow can only be measured here:
 *  - member settings: the two labels stay on one line and the two values start at the same x; a long unbroken context
 *    file or bundle name wraps inside its value column instead of widening the dialog; a wrapped bundle chip grows
 *    with its text and single-line chips keep 20px height;
 *  - member header: the full working directory is rendered without truncation or horizontal overflow. The label stays
 *    on one line, the path wraps naturally (including long unbroken segments and Windows paths), continuation lines
 *    align with the path start, and short/default/server-without-directory layouts do not gain extra rows.
 */
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = "/__member-settings-layout.js";
const headerEntry = "/__member-header-layout.js";
/** Member workdir path column design minimum, matching WorkDirMeta min-w-24 (6rem). */
const MIN_PATH_WIDTH = 96;
const headerSource = `
import React from "react";
import { createRoot } from "react-dom/client";
import { MemberHeader } from "/src/renderer/components/space/session/MemberHeader.tsx";
import { TooltipProvider } from "/src/renderer/components/ui/Tooltip.tsx";
import { createMockBridge } from "/src/renderer/mock/create-mock-bridge.ts";
import { installBridge } from "/src/renderer/api/bridge.ts";
import { MOCK_REMOTE_IDS } from "/src/renderer/mock/space-fixture.ts";
import "/src/renderer/styles/index.css";
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const server = params.get("mode") === "server";
const spaceWorkDir = params.get("spaceWorkDir") || undefined;
const sessionWorkspaceRoot = params.get("sessionWorkspaceRoot") || undefined;
const workDir = params.get("workDir") || undefined;
const worktreePath = params.get("worktree") || undefined;
const sessionWorkspaceResolved = params.get("sessionResolved") !== "false";
const gutter = params.get("gutter") === "1";
const agentId = server ? MOCK_REMOTE_IDS.ev2 : "agt_fe";
const member = {
  agentId, sessionId: server ? "" : "ses_fixture", addedBy: "coordinator", location: server ? "server" : "local",
  joinedAt: "2026-12-01T00:00:00.000Z", name: server ? "EV2" : "前端 Agent", description: "负责会员端和工作台页面",
  avatar: 1, local: !server, status: "idle", ...(server ? { remote: { connection: "online", pending: 0, queued: 0, running: 0, approval: 0, approvalIds: [], version: 1, stale: false } } : {}),
  ...(workDir ? { workDir } : {}),
  ...(worktreePath ? { worktree: { path: worktreePath, branch: "space/test", baseBranch: "main" } } : {}),
};
const detail = {
  space: { schemaVersion: 1, id: "spc_checkout", name: "结算页改版", avatar: 2, instructions: "", ...(spaceWorkDir ? { workDir: spaceWorkDir } : {}), coordinator: { sessionId: "ses_coord", model: null }, members: [member], state: "active", createdAt: "2026-12-01T00:00:00.000Z" },
  coordinator: { sessionId: "ses_coord", model: null, status: "idle" },
  members: [member],
};
const handle = createMockBridge({
  scenario: "space",
  handlers: { spaces: { get: async () => ({ ok: true, value: detail }), observe: async () => ({ ok: true, value: detail }) } },
});
installBridge(handle.bridge);
function Fixture() {
  return React.createElement(TooltipProvider, null,
    React.createElement("div", { style: { minHeight: "100vh", background: "var(--act-color-surface)" } },
      React.createElement("div", { style: { width: "100%", maxWidth: "880px", margin: "0 auto", maxHeight: gutter ? "100vh" : undefined, overflowY: gutter ? "auto" : undefined, scrollbarGutter: gutter ? "stable" : undefined } },
        React.createElement(MemberHeader, { spaceId: "spc_checkout", member, sessionWorkspaceRoot, sessionWorkspaceResolved }))));
}
createRoot(document.getElementById("root")).render(React.createElement(Fixture));`;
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
    resolveId(id) { if (id === entry) return entry; if (id === headerEntry) return headerEntry; },
    load(id) { if (id === entry) return source; if (id === headerEntry) return headerSource; },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        const route = req.url.split("?")[0];
        const script = route === "/__member-settings-layout" ? entry : route === "/__member-header-layout" ? headerEntry : null;
        if (!script) return next();
        try {
          const html = await vite.transformIndexHtml(req.url, `<div id="root"></div><script type="module" src="${script}"></script>`);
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

const basePath = "/Users/example/Desktop/code-project/side-project/actspace-agent/packages/space/space/src/test";
const headerCases = [
  { name: "local-short", mode: "local", spaceWorkDir: "/Users/example/projects/shared-alpha", sessionWorkspaceRoot: "/tmp/app", expected: "/tmp/app", lines: 1, modelSameLineAt: [480, 600, 1200] },
  { name: "local-default", mode: "local", expected: "默认工作区", lines: 1, modelSameLineAt: [480, 600, 1200] },
  { name: "local-session-root-no-space", mode: "local", sessionWorkspaceRoot: "/Users/example/independent", expected: "/Users/example/independent", lines: 1 },
  { name: "local-worktree-loading", mode: "local", spaceWorkDir: "/Users/example/projects/shared-alpha", worktree: "~/.actspace/worktrees/te/checkout-web", sessionResolved: false, expected: "~/.actspace/worktrees/te/checkout-web", wrappedAt: [480] },
  { name: "local-loading-no-shared-root", mode: "local", spaceWorkDir: "/Users/example/projects/shared-alpha", sessionResolved: false, expected: null, hiddenPath: "/Users/example/projects/shared-alpha" },
  { name: "local-loading-no-space-root", mode: "local", sessionResolved: false, expected: null, hiddenPaths: ["默认工作区", "工作目录"] },
  { name: "local-inherit-long", mode: "local", spaceWorkDir: `${basePath}/fixtures/checkout-web`, sessionWorkspaceRoot: `${basePath}/fixtures/checkout-web`, expected: `${basePath}/fixtures/checkout-web`, wrappedAt: [600, 480, 360], ownLineAt: [360], keepLastSegment: true, directoryBreaks: true },
  { name: "local-different-tail", mode: "local", spaceWorkDir: "/Users/example/projects/alpha", sessionWorkspaceRoot: "/Users/example/projects/alpha-web/packages/checkout-web/src/components/payment", expected: "/Users/example/projects/alpha-web/packages/checkout-web/src/components/payment", wrappedAt: [600, 480, 360], ownLineAt: [360], keepLastSegment: true, directoryBreaks: true },
  { name: "local-chinese-spaces", mode: "local", spaceWorkDir: "/Users/example/项目 资料/结算页 改版", sessionWorkspaceRoot: "/Users/example/项目 资料/结算页 改版/验收 报告/最终交付目录", expected: "/Users/example/项目 资料/结算页 改版/验收 报告/最终交付目录", wrappedAt: [480, 360], ownLineAt: [360], keepLastSegment: true },
  { name: "local-double-space", mode: "local", spaceWorkDir: "/Users/example/项目 资料/结算页 改版", sessionWorkspaceRoot: "/Users/example/项目 资料/结算页  改版/验收 报告/终验归档/交付清单/最终交付目录", expected: "/Users/example/项目 资料/结算页  改版/验收 报告/终验归档/交付清单/最终交付目录", wrappedAt: [600, 480, 360], ownLineAt: [360], keepLastSegment: true },
  { name: "local-continuous", mode: "local", spaceWorkDir: "/Users/example/projects/alpha", sessionWorkspaceRoot: "/Users/example/projects/" + "continuous_directory_name_".repeat(10) + "final-directory", expected: "/Users/example/projects/" + "continuous_directory_name_".repeat(10) + "final-directory", wrappedAt: [600, 480, 360], ownLineAt: [360] },
  { name: "local-windows", mode: "local", spaceWorkDir: "C:\\Users\\example\\projects\\alpha", sessionWorkspaceRoot: "C:\\Users\\example\\projects\\alpha\\packages\\checkout\\src\\components\\payment\\final-directory", expected: "C:\\Users\\example\\projects\\alpha\\packages\\checkout\\src\\components\\payment\\final-directory", wrappedAt: [600, 480, 360], ownLineAt: [360], keepLastSegment: true, directoryBreaks: true },
  { name: "local-segment-fixtures1", mode: "local", spaceWorkDir: "/Users/example/projects/shared-alpha", sessionWorkspaceRoot: `${basePath}/fixtures1/checkout-web`, expected: `${basePath}/fixtures1/checkout-web`, wrappedAt: [600, 480, 360], ownLineAt: [360], keepLastSegment: true, directoryBreaks: true },
  { name: "local-segment-workspaces", mode: "local", spaceWorkDir: "/Users/example/projects/shared-alpha", sessionWorkspaceRoot: `${basePath}/fixtures/workspaces/checkout-web`, expected: `${basePath}/fixtures/workspaces/checkout-web`, wrappedAt: [600, 480, 360], ownLineAt: [360], keepLastSegment: true, directoryBreaks: true },
  { name: "server-long", mode: "server", spaceWorkDir: "/Users/example/projects/alpha", workDir: "/srv/ev2/workspaces/space-demo/packages/checkout-web/src/components/payment/final-directory", expected: "/srv/ev2/workspaces/space-demo/packages/checkout-web/src/components/payment/final-directory", wrappedAt: [600, 480, 360], keepLastSegment: true, directoryBreaks: true },
  { name: "server-none", mode: "server", spaceWorkDir: "/Users/example/projects/alpha", expected: null },
];

function readMemberHeaderLayout() {
  const rectOf = (el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
  };
  const lineBoxes = (el) => {
    const lines = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      for (let index = 0; index < node.data.length; index += 1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getBoundingClientRect();
        if (!rect.width && !rect.height) continue;
        let current = lines.find((line) => Math.abs(rect.top - line.top) <= 1.5);
        if (!current) {
          current = { text: "", left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          lines.push(current);
        }
        current.text += node.data[index];
        current.left = Math.min(current.left, rect.left);
        current.right = Math.max(current.right, rect.right);
        current.top = Math.min(current.top, rect.top);
        current.bottom = Math.max(current.bottom, rect.bottom);
      }
    }
    return lines.sort((a, b) => a.top - b.top);
  };
  const header = document.querySelector('header[aria-label$="的信息"]');
  const meta = header?.querySelector("[data-member-workdir]") ?? header?.querySelector("p > span[title]") ?? null;
  const path = meta?.querySelector("[data-member-workdir-path]") ?? meta?.querySelector("b") ?? null;
  let label = meta?.querySelector("[data-member-workdir-label]") ?? null;
  if (!label && meta) {
    const truncate = meta.querySelector("span.truncate");
    const node = truncate?.firstChild?.nodeType === Node.TEXT_NODE ? truncate.firstChild : null;
    if (node?.textContent?.trim()) {
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, node.textContent.length);
      const rect = range.getBoundingClientRect();
      const lines = [...range.getClientRects()].filter((item) => item.width > 0 || item.height > 0).map((item) => ({ text: node.textContent.trim(), left: item.left, right: item.right, top: item.top, bottom: item.bottom }));
      label = { textContent: node.textContent.trim(), getBoundingClientRect: () => rect, lines };
    }
  }
  const icon = meta?.querySelector("svg") ?? null;
  const paragraph = meta?.parentElement ?? [...(header?.querySelectorAll("p") ?? [])].find((node) => (node.textContent ?? "").includes("模型 ·")) ?? null;
  const model = paragraph ? [...paragraph.children].find((child) => child !== meta && (child.textContent ?? "").trim().startsWith("模型 ·")) ?? null : null;
  const rangeText = path ? (() => { const range = document.createRange(); range.selectNodeContents(path); return range.toString(); })() : null;
  let selectionText = null;
  if (path) {
    const range = document.createRange();
    range.selectNodeContents(path);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    selectionText = selection?.toString() ?? null;
  }
  const labelRow = label?.parentElement ?? null;
  const labelRect = label ? rectOf(label) : null;
  const rowRect = labelRow ? rectOf(labelRow) : null;
  const rawGap = labelRow ? Number.parseFloat(getComputedStyle(labelRow).columnGap) : NaN;
  const gap = Number.isFinite(rawGap) ? rawGap : 0;
  const inline = labelRect && rowRect ? {
    width: rowRect.width,
    gap,
    labelWidth: labelRect.width,
    // Independent free space for the path beside the one-line label, before considering the path itself.
    available: rowRect.width - labelRect.width - gap,
  } : null;
  return {
    viewport: { width: innerWidth, height: innerHeight },
    document: { clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth },
    header: header ? { ...rectOf(header), text: header.textContent ?? "", clientWidth: header.clientWidth, scrollWidth: header.scrollWidth, clientHeight: header.clientHeight, scrollHeight: header.scrollHeight } : null,
    meta: meta ? { ...rectOf(meta), clientWidth: meta.clientWidth, scrollWidth: meta.scrollWidth, clientHeight: meta.clientHeight, scrollHeight: meta.scrollHeight } : null,
    row: labelRow ? { ...rectOf(labelRow), clientWidth: labelRow.clientWidth, scrollWidth: labelRow.scrollWidth } : null,
    path: path ? { text: path.textContent, rangeText, selectionText, rect: rectOf(path), clientWidth: path.clientWidth, scrollWidth: path.scrollWidth, clientHeight: path.clientHeight, scrollHeight: path.scrollHeight, lines: lineBoxes(path) } : null,
    label: label ? { text: label.textContent, rect: rectOf(label), lines: label.lines ?? lineBoxes(label) } : null,
    inline,
    icon: icon ? rectOf(icon) : null,
    model: model ? rectOf(model) : null,
    actions: header ? [...header.querySelectorAll("button")].map((button) => ({ label: button.getAttribute("aria-label") ?? (button.textContent ?? "").trim(), disabled: button.disabled, rect: rectOf(button) })) : [],
  };
}

const intersects = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

async function copySelectedPath(page) {
  // Headless Chrome keeps its clipboard inside the isolated browser process, not the user's pasteboard.
  await page.evaluate(() => navigator.clipboard.writeText("__member_workdir_copy_sentinel__"));
  await page.keyboard.press(process.platform === "darwin" ? "Meta+C" : "Control+C");
  return page.evaluate(() => navigator.clipboard.readText());
}

/** Set the header wrapper width from independent geometry (label width + gap + target free space), not from the path result. */
async function setHeaderInlineAvailable(page, targetAvailable) {
  await page.evaluate((target) => {
    const header = document.querySelector('header[aria-label$="的信息"]');
    const label = header?.querySelector("[data-member-workdir-label]");
    const row = label?.parentElement;
    const wrapper = header?.parentElement;
    if (!label || !row || !wrapper) throw new Error("boundary: workdir label row or wrapper missing");
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    const rowWidth = row.getBoundingClientRect().width;
    const labelWidth = label.getBoundingClientRect().width;
    const wrapperWidth = wrapper.getBoundingClientRect().width;
    const targetRowWidth = labelWidth + gap + target;
    wrapper.style.width = `${wrapperWidth + (targetRowWidth - rowWidth)}px`;
  }, targetAvailable);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function assertMemberHeaderBoundary(label, layout, expected, targetAvailable, ownLine) {
  assert.ok(layout.header && layout.meta && layout.path && layout.label && layout.inline, `${label}: missing workdir boundary parts: ${JSON.stringify(layout)}`);
  assert.ok(layout.header.scrollWidth <= layout.header.clientWidth + 1, `${label}: header overflows horizontally: ${JSON.stringify(layout.header)}`);
  assert.ok(layout.document.scrollWidth <= layout.document.clientWidth + 1, `${label}: page overflows horizontally: ${JSON.stringify(layout.document)}`);
  assert.ok(Math.abs(layout.inline.available - targetAvailable) <= 0.5, `${label}: independent inline space was not ${targetAvailable}px: ${JSON.stringify(layout.inline)}`);
  assert.equal(layout.path.text, expected, `${label}: workdir text changed`);
  assert.equal(layout.path.rangeText, expected, `${label}: selected workdir text changed`);
  assert.equal(layout.path.selectionText, expected, `${label}: real selection text changed: ${JSON.stringify(layout.path.selectionText)}`);
  assert.equal(layout.path.lines.map((line) => line.text).join(""), expected, `${label}: workdir characters were clipped`);
  assert.ok(layout.path.scrollWidth <= layout.path.clientWidth, `${label}: path scrolls horizontally: ${JSON.stringify(layout.path)}`);
  assert.ok(layout.path.scrollHeight <= layout.path.clientHeight + 1, `${label}: path clips vertically: ${JSON.stringify(layout.path)}`);
  for (const line of layout.path.lines) {
    assert.ok(line.left >= layout.meta.left - 0.5 && line.right <= layout.meta.right + 0.5, `${label}: path line escapes workdir box: ${JSON.stringify({ line, meta: layout.meta })}`);
    assert.ok(line.top >= layout.meta.top - 0.5 && line.bottom <= layout.meta.bottom + 1, `${label}: path line escapes workdir height: ${JSON.stringify({ line, meta: layout.meta })}`);
  }
  const labelLine = layout.label.lines[0];
  const firstLine = layout.path.lines[0];
  const lastLine = layout.path.lines.at(-1);
  assert.ok(lastLine.text.endsWith("checkout-web"), `${label}: final directory segment was split across lines: ${JSON.stringify(layout.path.lines)}`);
  if (ownLine) {
    assert.ok(firstLine.top >= labelLine.bottom - 1, `${label}: path should take its own line when available ${layout.inline.available}px < ${MIN_PATH_WIDTH}px: ${JSON.stringify({ label: layout.label, lines: layout.path.lines })}`);
    assert.ok(Math.abs(layout.path.rect.width - layout.inline.width) <= 0.5, `${label}: own-line path should use the full row width: ${JSON.stringify({ path: layout.path.rect, inline: layout.inline })}`);
  } else {
    assert.ok(Math.abs(firstLine.top - labelLine.top) <= 2, `${label}: path should share the label line when available ${layout.inline.available}px >= ${MIN_PATH_WIDTH}px: ${JSON.stringify({ label: layout.label, line: firstLine })}`);
    assert.ok(Math.abs(layout.path.rect.width - targetAvailable) <= 0.5, `${label}: inline path should take the remaining width: ${JSON.stringify({ path: layout.path.rect, targetAvailable })}`);
  }
  for (const action of layout.actions) assert.ok(!intersects(layout.meta, action.rect), `${label}: workdir overlaps action ${action.label}: ${JSON.stringify({ meta: layout.meta, action })}`);
  if (layout.model) assert.ok(!intersects(layout.meta, layout.model), `${label}: workdir overlaps model row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
}

function assertMemberHeaderLayout(label, layout, item, width) {
  assert.ok(layout.header, `${label}: missing member header`);
  assert.ok(layout.header.scrollWidth <= layout.header.clientWidth + 1, `${label}: header overflows horizontally: ${JSON.stringify(layout.header)}`);
  assert.ok(layout.document.scrollWidth <= layout.document.clientWidth + 1, `${label}: page overflows horizontally: ${JSON.stringify(layout.document)}`);
  assert.ok(layout.header.scrollHeight <= layout.header.clientHeight + 1, `${label}: header content is clipped vertically: ${JSON.stringify(layout.header)}`);
  const expectedActions = item.mode === "server" ? 1 : 2;
  assert.equal(layout.actions.length, expectedActions, `${label}: unexpected actions: ${JSON.stringify(layout.actions)}`);
  for (const action of layout.actions) {
    assert.equal(action.disabled, false, `${label}: action disabled: ${JSON.stringify(action)}`);
    assert.ok(action.rect.left >= layout.header.left && action.rect.right <= layout.header.right + 0.5 && action.rect.top >= layout.header.top - 0.5 && action.rect.bottom <= layout.header.bottom + 0.5, `${label}: action escapes header: ${JSON.stringify(action)}`);
  }
  if (item.expected === null) {
    assert.equal(layout.meta, null, `${label}: unexpected workdir row: ${JSON.stringify(layout.meta)}`);
    assert.ok(layout.model, `${label}: model row missing when workdir is hidden`);
    if (item.hiddenPath) assert.ok(!(layout.header?.text ?? "").includes(item.hiddenPath), `${label}: shared Space root was shown before the session resolved`);
    for (const hidden of item.hiddenPaths ?? []) assert.ok(!(layout.header?.text ?? "").includes(hidden), `${label}: ${hidden} was shown before the session resolved`);
    return;
  }
  assert.ok(layout.meta && layout.path && layout.label && layout.icon, `${label}: missing workdir parts: ${JSON.stringify(layout)}`);
  if (item.name === "local-double-space") assert.ok(item.expected.includes("  "), `${label}: double-space workdir fixture lost consecutive spaces`);
  assert.ok(layout.meta.scrollWidth <= layout.meta.clientWidth + 0.5, `${label}: workdir meta overflows horizontally: ${JSON.stringify(layout.meta)}`);
  if (layout.row) assert.ok(layout.row.scrollWidth <= layout.row.clientWidth + 0.5, `${label}: workdir row overflows horizontally: ${JSON.stringify(layout.row)}`);
  assert.equal(layout.path.text, item.expected, `${label}: workdir text changed`);
  assert.equal(layout.path.rangeText, item.expected, `${label}: selected workdir text changed`);
  assert.equal(layout.path.selectionText, item.expected, `${label}: real selection text changed: ${JSON.stringify(layout.path.selectionText)}`);
  assert.equal(layout.path.lines.map((line) => line.text).join(""), item.expected, `${label}: workdir characters were clipped`);
  assert.ok(layout.path.scrollWidth <= layout.path.clientWidth, `${label}: path scrolls horizontally: ${JSON.stringify(layout.path)}`);
  assert.ok(layout.path.scrollHeight <= layout.path.clientHeight + 1, `${label}: path clips vertically: ${JSON.stringify(layout.path)}`);
  assert.ok(layout.path.clientWidth > 0, `${label}: path has no width`);
  assert.ok(layout.label.lines.length === 1, `${label}: workdir label wrapped: ${JSON.stringify(layout.label)}`);
  const labelLine = layout.label.lines[0];
  assert.ok(layout.icon.top >= labelLine.top - 1 && layout.icon.bottom <= labelLine.bottom + 1, `${label}: icon leaves workdir label line: ${JSON.stringify({ icon: layout.icon, label: layout.label })}`);
  assert.ok(Math.abs((layout.icon.top + layout.icon.bottom) / 2 - (labelLine.top + labelLine.bottom) / 2) <= 2, `${label}: icon is not aligned with workdir label: ${JSON.stringify({ icon: layout.icon, label: layout.label })}`);
  assert.ok(layout.icon.right <= layout.label.rect.left - 3, `${label}: icon overlaps workdir label: ${JSON.stringify({ icon: layout.icon, label: layout.label })}`);
  assert.ok(layout.path.lines.length >= 1, `${label}: path has no visible characters`);
  const firstLine = layout.path.lines[0];
  const lastLine = layout.path.lines.at(-1);
  for (const line of layout.path.lines) {
    assert.ok(line.left >= layout.meta.left - 0.5 && line.right <= layout.meta.right + 0.5, `${label}: path line escapes workdir box: ${JSON.stringify({ line, meta: layout.meta })}`);
    assert.ok(line.top >= layout.meta.top - 0.5 && line.bottom <= layout.meta.bottom + 1, `${label}: path line escapes workdir height: ${JSON.stringify({ line, meta: layout.meta })}`);
  }
  assert.ok(lastLine.text.endsWith(item.expected.at(-1)), `${label}: last path segment is not visible: ${JSON.stringify(layout.path.lines)}`);
  assert.ok(lastLine.right <= layout.meta.right + 0.5, `${label}: last path character is clipped: ${JSON.stringify(layout.path.lines)}`);
  for (const line of layout.path.lines.slice(1)) {
    assert.ok(Math.abs(line.left - firstLine.left) <= 1, `${label}: continuation line not aligned with path start: ${JSON.stringify(layout.path.lines)}`);
  }
  const ownLine = item.ownLineAt?.includes(width) ?? false;
  if (ownLine) {
    assert.ok(firstLine.top >= layout.label.lines[0].bottom - 1, `${label}: path should naturally take its own line: ${JSON.stringify({ label: layout.label, lines: layout.path.lines })}`);
  } else {
    assert.ok(Math.abs(firstLine.top - layout.label.lines[0].top) <= 2, `${label}: path first line not aligned with workdir label: ${JSON.stringify({ label: layout.label, line: firstLine })}`);
  }
  if (item.lines === 1) {
    assert.equal(layout.path.lines.length, 1, `${label}: short/default workdir should stay one line: ${JSON.stringify(layout.path.lines)}`);
    assert.ok(layout.meta.height <= 20.5, `${label}: short/default workdir gained an extra row: ${JSON.stringify(layout.meta)}`);
  }
  if (item.wrappedAt?.includes(width)) assert.ok(layout.path.lines.length > 1, `${label}: long workdir did not wrap: ${JSON.stringify(layout.path.lines)}`);
  if (item.keepLastSegment) {
    const slash = Math.max(item.expected.lastIndexOf("/"), item.expected.lastIndexOf("\\"));
    const lastSegment = slash >= 0 ? item.expected.slice(slash + 1) : item.expected;
    assert.ok(lastLine.text.endsWith(lastSegment), `${label}: final directory segment was split across lines: ${JSON.stringify(layout.path.lines)}`);
  }
  if (item.directoryBreaks) {
    for (const line of layout.path.lines.slice(0, -1)) {
      assert.ok(/[\\/]$/.test(line.text), `${label}: line broke inside a directory segment: ${JSON.stringify(layout.path.lines)}`);
    }
  }
  for (const action of layout.actions) assert.ok(!intersects(layout.meta, action.rect), `${label}: workdir overlaps action ${action.label}: ${JSON.stringify({ meta: layout.meta, action })}`);
  if (layout.model) {
    assert.ok(!intersects(layout.meta, layout.model), `${label}: workdir overlaps model row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
    assert.ok(layout.model.left >= layout.header.left && layout.model.right <= layout.header.right + 0.5, `${label}: model row escapes header: ${JSON.stringify(layout.model)}`);
  }
  if (item.modelSameLineAt?.includes(width)) {
    assert.ok(layout.model, `${label}: model row missing`);
    const modelSharesMetaRow = layout.model.top < layout.meta.bottom - 0.5 && layout.model.bottom > layout.meta.top + 0.5;
    assert.ok(modelSharesMetaRow, `${label}: model wrapped away from workdir row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
    assert.ok(layout.model.left >= layout.meta.right - 0.5, `${label}: model not placed after workdir row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
  }
  console.log(`${label}: lines=${layout.path.lines.length}, path=${Math.round(layout.path.rect.width)}x${Math.round(layout.path.rect.height)}, header=${Math.round(layout.header.height)}, meta=${Math.round(layout.meta.width)}, pathLefts=${layout.path.lines.map((line) => Math.round(line.left)).join("/")}`);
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
  for (const theme of ["light", "dark"]) for (const item of headerCases) for (const width of [600, 480, 1200, 360]) {
    if (width === 360 && !item.wrappedAt?.includes(360)) continue;
    const page = await browser.newPage({ viewport: { width, height: 700 } });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const params = new URLSearchParams({ theme, mode: item.mode ?? "local", pushes: "off" });
    if (item.spaceWorkDir) params.set("spaceWorkDir", item.spaceWorkDir);
    if (item.sessionWorkspaceRoot) params.set("sessionWorkspaceRoot", item.sessionWorkspaceRoot);
    if (item.workDir) params.set("workDir", item.workDir);
    if (item.worktree) params.set("worktree", item.worktree);
    if (item.sessionResolved === false) params.set("sessionResolved", "false");
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__member-header-layout?${params}`);
    await page.waitForFunction((expected) => {
      const header = document.querySelector('header[aria-label$="的信息"]');
      if (!header || !header.textContent?.includes("模型 ·")) return false;
      if (expected === null) return true;
      return Boolean(header.querySelector("[data-member-workdir-path], p b"));
    }, item.expected, { timeout: 15000 });
    const layout = await page.evaluate(readMemberHeaderLayout);
    const label = `member-header/${item.name}/${width}/${theme}`;
    assertMemberHeaderLayout(label, layout, item, width);
    if (item.expected !== null) {
      const copyText = await copySelectedPath(page);
      assert.equal(copyText, item.expected, `${label}: copied workdir text changed: ${JSON.stringify(copyText)}`);
    }
    if (width === 600 && theme === "light") {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      if (item.mode !== "server") {
        await page.getByRole("button", { name: "留下", exact: true }).click();
        await page.getByRole("dialog", { name: "留下它" }).waitFor();
        await page.getByRole("button", { name: "再想想", exact: true }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      }
    }
    await page.close();
  }
  // Boundary around the path column's design minimum: expected line placement derives from independent inline
  // space (row width - one-line label width - gap) and MIN_PATH_WIDTH, not from the path's measured outcome.
  const boundaryPath = `${basePath}/fixtures/checkout-web`;
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 480, height: 700 } });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const params = new URLSearchParams({ theme, mode: "local", pushes: "off", spaceWorkDir: boundaryPath, sessionWorkspaceRoot: boundaryPath });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__member-header-layout?${params}`);
    await page.waitForFunction((expected) => {
      const header = document.querySelector('header[aria-label$="的信息"]');
      return Boolean(header?.textContent?.includes("模型 ·") && header.querySelector("[data-member-workdir-path]")?.textContent === expected);
    }, boundaryPath, { timeout: 15000 });
    for (const [side, target, ownLine] of [["below", MIN_PATH_WIDTH - 1, true], ["above", MIN_PATH_WIDTH + 1, false]]) {
      const label = `member-header-boundary/${theme}/${side}`;
      await setHeaderInlineAvailable(page, target);
      const layout = await page.evaluate(readMemberHeaderLayout);
      assertMemberHeaderBoundary(label, layout, boundaryPath, target, ownLine);
      const copyText = await copySelectedPath(page);
      assert.equal(copyText, boundaryPath, `${label}: copied workdir text changed: ${JSON.stringify(copyText)}`);
      console.log(`${label}: available=${layout.inline.available.toFixed(2)}px min=${MIN_PATH_WIDTH}px ${ownLine ? "own-line" : "same-line"} lines=${layout.path.lines.length}`);
    }
    await page.close();
  }
  // Product-equivalent scrollbar-gutter and narrow containers: check local meta/row/path/text bounds,
  // and ensure short/default paths stay beside the model instead of reserving the 96px long-path threshold.
  const gutterPath = `${basePath}/fixtures/checkout-web`;
  const gutterCases = [
    { name: "gutter-long-336", width: 336, path: gutterPath, expected: gutterPath, long: true, keepLastSegment: false },
    { name: "gutter-long-340", width: 340, path: gutterPath, expected: gutterPath, long: true, keepLastSegment: false },
    { name: "gutter-long-354", width: 354, path: gutterPath, expected: gutterPath, long: true, keepLastSegment: true },
    { name: "gutter-short-491", width: 491, path: "/srv/app", expected: "/srv/app", modelSameLine: true },
    { name: "gutter-short-400", width: 400, path: "/srv/app", expected: "/srv/app", sameLineWithLabel: true },
    { name: "gutter-default-491", width: 491, path: undefined, expected: "默认工作区", modelSameLine: true },
  ];
  for (const theme of ["light", "dark"]) for (const item of gutterCases) {
    const page = await browser.newPage({ viewport: { width: item.width, height: 700 } });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const params = new URLSearchParams({ theme, mode: "local", pushes: "off", gutter: "1" });
    if (item.path !== undefined) {
      params.set("spaceWorkDir", item.path);
      params.set("sessionWorkspaceRoot", item.path);
    }
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__member-header-layout?${params}`);
    await page.waitForFunction((expected) => {
      const header = document.querySelector('header[aria-label$="的信息"]');
      const path = header?.querySelector("[data-member-workdir-path]");
      return Boolean(header && path && path.textContent === expected);
    }, item.expected, { timeout: 15000 });
    const layout = await page.evaluate(readMemberHeaderLayout);
    const label = `member-header-gutter/${item.name}/${theme}`;
    assert.ok(layout.header && layout.meta && layout.row && layout.path && layout.label && layout.inline, `${label}: missing parts: ${JSON.stringify(layout)}`);
    assert.ok(layout.header.scrollWidth <= layout.header.clientWidth + 1, `${label}: header overflows horizontally: ${JSON.stringify(layout.header)}`);
    assert.ok(layout.document.scrollWidth <= layout.document.clientWidth + 1, `${label}: page overflows horizontally: ${JSON.stringify(layout.document)}`);
    assert.ok(layout.meta.scrollWidth <= layout.meta.clientWidth + 0.5, `${label}: workdir meta overflows locally: ${JSON.stringify({ meta: layout.meta, headerWidth: layout.header.width })}`);
    assert.ok(layout.row.scrollWidth <= layout.row.clientWidth + 0.5, `${label}: workdir row overflows locally: ${JSON.stringify({ row: layout.row, headerWidth: layout.header.width })}`);
    assert.equal(layout.path.text, item.expected, `${label}: workdir text changed`);
    assert.equal(layout.path.rangeText, item.expected, `${label}: selected workdir text changed`);
    assert.equal(layout.path.selectionText, item.expected, `${label}: real selection text changed: ${JSON.stringify(layout.path.selectionText)}`);
    assert.equal(layout.path.lines.map((line) => line.text).join(""), item.expected, `${label}: workdir characters were clipped`);
    assert.ok(layout.path.scrollWidth <= layout.path.clientWidth, `${label}: path scrolls horizontally: ${JSON.stringify(layout.path)}`);
    assert.ok(layout.path.scrollHeight <= layout.path.clientHeight + 1, `${label}: path clips vertically: ${JSON.stringify(layout.path)}`);
    assert.ok(layout.path.rect.left >= layout.meta.left - 0.5 && layout.path.rect.right <= layout.meta.right + 0.5, `${label}: path box escapes workdir meta: ${JSON.stringify({ path: layout.path.rect, meta: layout.meta })}`);
    for (const line of layout.path.lines) {
      assert.ok(line.left >= layout.meta.left - 0.5 && line.right <= layout.meta.right + 0.5, `${label}: path text escapes workdir meta: ${JSON.stringify({ line, meta: layout.meta })}`);
      assert.ok(line.right <= layout.header.right + 0.5, `${label}: path text escapes header: ${JSON.stringify({ line, header: layout.header })}`);
    }
    const labelLine = layout.label.lines[0];
    const firstLine = layout.path.lines[0];
    if (item.long) {
      assert.ok(layout.inline.available < MIN_PATH_WIDTH, `${label}: expected available < ${MIN_PATH_WIDTH}px, got ${layout.inline.available}px`);
      assert.ok(firstLine.top >= labelLine.bottom - 1, `${label}: long path should take its own line when available ${layout.inline.available}px < ${MIN_PATH_WIDTH}px: ${JSON.stringify(layout.path.lines)}`);
      assert.ok(layout.path.rect.width <= layout.row.width + 0.5, `${label}: own-line path exceeds row width: ${JSON.stringify({ path: layout.path.rect, row: layout.row })}`);
      const tail = item.keepLastSegment ? "checkout-web" : "web";
      assert.ok(layout.path.lines.at(-1).text.endsWith(tail), `${label}: final directory tail missing: ${JSON.stringify(layout.path.lines)}`);
    } else if (item.sameLineWithLabel) {
      assert.ok(Math.abs(firstLine.top - labelLine.top) <= 2, `${label}: short path should share label line: ${JSON.stringify({ label: layout.label, line: firstLine })}`);
    }
    if (item.modelSameLine) {
      assert.ok(layout.model, `${label}: model row missing`);
      const modelSharesMetaRow = layout.model.top < layout.meta.bottom - 0.5 && layout.model.bottom > layout.meta.top + 0.5;
      assert.ok(modelSharesMetaRow, `${label}: model wrapped away from workdir row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
      assert.ok(layout.model.left >= layout.meta.right - 0.5, `${label}: model not placed after workdir row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
    }
    for (const action of layout.actions) assert.ok(!intersects(layout.meta, action.rect), `${label}: workdir overlaps action ${action.label}: ${JSON.stringify({ meta: layout.meta, action })}`);
    if (layout.model) assert.ok(!intersects(layout.meta, layout.model), `${label}: workdir overlaps model row: ${JSON.stringify({ meta: layout.meta, model: layout.model })}`);
    const copyText = await copySelectedPath(page);
    assert.equal(copyText, item.expected, `${label}: copied workdir text changed: ${JSON.stringify(copyText)}`);
    console.log(`${label}: header=${layout.header.width}x${Math.round(layout.header.height)}, meta=${layout.meta.width}, row=${layout.row.width}, available=${layout.inline.available.toFixed(2)}, path=${layout.path.rect.width}x${layout.path.rect.height}, lines=${layout.path.lines.length}`);
    await page.close();
  }
} finally {
  await browser?.close(); await server.close();
}
