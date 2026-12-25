/**
 * Real Chromium checks for the edges of four small controls; no IPC, application data, or Provider.
 * jsdom does no layout and resolves no colours, so none of this can be asserted in unit tests.
 *  1. The model menu's Options panel stays inside the window: in the app at narrow widths, and in a
 *     fixture with the shortest menu and the tallest panel.
 *  2. The workspace row's collapse button in the sidebar has a 24×24 hit area around its 16×16 icon.
 *  3. A session row in the sidebar takes clicks over its full 30px height, not only on the line of text.
 *  4. A Switch that is off has an outline with at least 3:1 contrast on every backdrop colour.
 */
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = "/__control-bounds.js";
// Same list as TEXT_BACKDROP_TOKENS in scripts/check-frontend-theme-colors.mjs.
const BACKDROP_TOKENS = ["bg", "sidebar", "surface", "surface-subtle", "surface-raised", "hover-overlay", "selected", "sidebar-selected"];
const source = `
import React from "react";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "/src/renderer/components/composer/ModelPicker.tsx";
import { TooltipProvider } from "/src/renderer/components/ui/Tooltip.tsx";
import { Switch } from "/src/renderer/components/ui/Switch.tsx";
import "/src/renderer/styles/index.css";
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";
// One model that accepts every reasoning effort: the shortest menu with the tallest Options panel.
const spec = { id: "fixture:all-efforts", label: "All Efforts", provider: "openrouter", apiModel: "all-efforts",
  thinkingDefault: true, supportsThinkingToggle: false, reasoningEfforts: null, reasoningMandatory: true, defaultSpeed: "default" };
const catalog = { source: "local-providers", groups: [{ key: "fixture", label: "Fixture", models: [{ id: spec.id, label: spec.label }] }] };
function Picker() {
  const [open, setOpen] = React.useState(false);
  const [values, setValues] = React.useState({});
  // The follow-up composer puts the model button 65px above the bottom of the window.
  return React.createElement("div", { style: { position: "fixed", left: Number(params.get("left")), bottom: 65 } },
    React.createElement(ModelPicker, { open, onOpenChange: setOpen, triggerLabel: spec.label, triggerTitle: spec.label, catalog,
      selectedModelId: spec.id, onSelect: () => setOpen(false),
      options: { find: () => spec, values,
        onChange: (id, update) => setValues((current) => ({ ...current, [id]: update(current[id] ?? { thinkingEnabled: true }) })) } }));
}
function Switches() {
  return React.createElement("div", null, ${JSON.stringify(BACKDROP_TOKENS)}.map((token) =>
    React.createElement("div", { key: token, "data-backdrop": token, style: { display: "flex", gap: 12, padding: 12, background: "var(--act-color-" + token + ")" } },
      React.createElement(Switch, { checked: false, ariaLabel: token + " off", onChange: () => {} }),
      React.createElement(Switch, { checked: true, ariaLabel: token + " on", onChange: () => {} }))));
}
createRoot(document.getElementById("root")).render(React.createElement(TooltipProvider, null, React.createElement(params.get("view") === "switches" ? Switches : Picker)));`;
const server = await createServer({
  root: desktop, configFile: resolve(desktop, "vite.config.mts"),
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  plugins: [{
    name: "control-bounds-fixture",
    resolveId(id) { if (id === entry) return entry; },
    load(id) { if (id === entry) return source; },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url.split("?")[0] !== "/__control-bounds") return next();
        try {
          const html = await vite.transformIndexHtml(req.url, `<div id="root"></div><script type="module" src="${entry}"></script>`);
          res.setHeader("Content-Type", "text/html"); res.end(html);
        } catch (error) { next(error); }
      });
    },
  }],
});

/** Opens the model menu, then the Options panel of its first editable row; returns both boxes and the window size. */
async function openModelOptions(page) {
  await page.locator("button.model-button").first().click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  const edit = page.getByRole("button", { name: /^编辑 .* 选项$/ });
  const row = menu.locator(".model-menu-row").filter({ has: edit }).first();
  await row.hover();
  await row.locator(edit).click();
  // Both layers slide in by a few px; measure after the entered classes are on.
  await page.waitForFunction(() => document.querySelector(".model-menu")?.classList.contains("opacity-100")
    && document.querySelector(".model-options-menu")?.classList.contains("opacity-100"));
  return page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
    const box = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    return { panel: box(".model-options-menu"), menu: box(".model-menu"), viewport: { width: innerWidth, height: innerHeight } };
  });
}

/** Waits for a true/false attribute to leave `before`; the state behind it may update a tick after the click. */
async function flipped(locator, attribute, before, message) {
  const deadline = Date.now() + 5000;
  while ((await locator.getAttribute(attribute)) === before) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function assertInsideWindow(label, { panel, viewport }) {
  assert.ok(
    panel.left >= 0 && panel.top >= 0 && panel.right <= viewport.width && panel.bottom <= viewport.height,
    `${label}: Options panel is outside the window: ${JSON.stringify({ panel, viewport })}`,
  );
}

let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: "chrome" });
  const open = async (url, width, height = 760) => {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(`${origin}${url}`);
    return page;
  };
  // The mock shows a one-off toast over the bottom of the window; it would sit on top of the composer.
  const dismissToast = (page) => page.getByRole("button", { name: "关闭插件提示", exact: true }).click({ timeout: 5000 }).catch(() => {});

  // 1a. In the app. 480 is the minimum window width: the panel fits on neither side of the menu there.
  for (const scenario of ["long-session", "empty"]) for (const width of [480, 560, 900]) {
    const page = await open(`/?mock=${scenario}`, width);
    await page.locator("button.model-button").first().waitFor();
    await dismissToast(page);
    const layout = await openModelOptions(page);
    assertInsideWindow(`${scenario}/${width}`, layout);
    if (width === 900) {
      assert.ok(layout.panel.right <= layout.menu.left || layout.panel.left >= layout.menu.right,
        `${scenario}/${width}: Options panel covers the menu although one side has room: ${JSON.stringify(layout)}`);
    }
    // Reachable, not only inside the window: the switch in the panel takes a real click.
    const toggle = page.locator(".model-options-menu").getByRole("switch", { name: /Thinking/ });
    const checked = await toggle.getAttribute("aria-checked");
    await toggle.click();
    await flipped(toggle, "aria-checked", checked, `${scenario}/${width}: Thinking switch did not take the click`);
    console.log(`PASS model options ${scenario}/${width}: panel inside the window; Thinking switch clickable`);
    await page.context().close();
  }

  // 1b. Shortest menu, tallest panel: top-aligned with the menu it would run past the bottom of the window.
  for (const [width, left] of [[480, 59], [900, 703]]) {
    const page = await open(`/__control-bounds?left=${left}&theme=${width === 480 ? "dark" : "light"}`, width);
    const layout = await openModelOptions(page);
    assertInsideWindow(`all-efforts/${width}`, layout);
    assert.ok(layout.panel.bottom - layout.panel.top > layout.menu.bottom - layout.menu.top,
      `all-efforts/${width}: fixture must make the panel taller than the menu: ${JSON.stringify(layout)}`);
    const thinking = page.getByRole("switch", { name: /Thinking/ });
    assert.ok(await thinking.isDisabled());
    assert.equal(await thinking.evaluate(el => getComputedStyle(el).opacity), "1");
    await page.keyboard.press("Tab");
    const fast = page.getByRole("switch", { name: /Fast/ });
    assert.ok(await fast.evaluate(el => document.activeElement === el), "Tab skips mandatory Thinking");
    await page.keyboard.press("Space");
    await flipped(fast, "aria-checked", "false", "Space turns Fast on");
    assert.equal(await thinking.getAttribute("aria-checked"), "true");
    await page.keyboard.press("Enter");
    await flipped(fast, "aria-checked", "true", "reset follows model speed");
    await page.locator(".model-options-menu").getByRole("button", { name: "Ultra", exact: true }).click();
    console.log(`PASS model options all-efforts/${width}: panel taller than the menu stays inside the window; last effort clickable`);
    await page.context().close();
  }

  // 2. The icon slot is drawn 16×16; a pseudo-element extends its hit area by 4px on each side, and no further.
  {
    const page = await open("/?mock=long-session", 1280);
    const slot = page.locator(".workspace-icon-slot").first();
    await slot.waitFor();
    const box = await slot.boundingBox();
    assert.deepEqual([box.width, box.height], [16, 16], "the icon slot itself stays 16×16");
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const around = (distance) => [
      [box.x - distance, center.y], [box.x + box.width + distance, center.y],
      [center.x, box.y - distance], [center.x, box.y + box.height + distance],
    ];
    const hits = (points) => slot.evaluate((element, points) => points.map(([x, y]) => element.contains(document.elementFromPoint(x, y))), points);
    assert.deepEqual(await hits(around(3)), [true, true, true, true], "3px outside the icon must still hit the collapse button");
    assert.deepEqual(await hits(around(5)), [false, false, false, false], "5px outside the icon must not hit the collapse button");
    const expanded = await slot.getAttribute("aria-expanded");
    await page.mouse.click(box.x - 3, center.y);
    await flipped(slot, "aria-expanded", expanded, "a click 3px left of the icon must toggle the workspace");
    console.log("PASS workspace collapse button: 24×24 hit area around the 16×16 icon; a click beside the icon toggles");
    await page.context().close();
  }

  // 3. A session row highlights as a whole, but its title button is one line of text high (about 19px of the 30px).
  //    A pseudo-element stretches the button's hit area over the row height, and must stop there.
  {
    const page = await open("/?mock=sidebar", 1280);
    await page.locator(".session-row").first().waitFor();
    // A row with a session row directly above and below it, so that reaching into a neighbour shows.
    const probe = await page.evaluate(() => {
      const isRow = (element) => Boolean(element?.classList.contains("session-row"));
      const row = [...document.querySelectorAll(".session-row:not(.is-active)")]
        .find((candidate) => isRow(candidate.previousElementSibling) && isRow(candidate.nextElementSibling));
      const title = row.querySelector("button:has(.session-row-title)");
      const box = row.getBoundingClientRect();
      const x = title.getBoundingClientRect().left + 40;
      const hit = (y) => title.contains(document.elementFromPoint(x, y));
      const inside = [];
      for (let y = box.top + 0.5; y < box.bottom; y += 1) inside.push(hit(y));
      return { id: row.dataset.sessionId, x, top: box.top, height: box.height, inside, neighbours: [hit(box.top - 2.5), hit(box.bottom + 2.5)] };
    });
    assert.equal(probe.height, 30, "a session row is 30px high");
    assert.ok(probe.inside.every(Boolean),
      `every pixel row of a session row must hit its title button: ${probe.inside.map((hit) => (hit ? "1" : "0")).join("")}`);
    assert.deepEqual(probe.neighbours, [false, false], "the title button's hit area must not reach into the rows above and below");
    // Real clicks on the first and on the last pixel row.
    const rowOf = (id) => page.locator(`.session-row[data-session-id="${id}"]`);
    const titleOf = (id) => rowOf(id).locator("button").filter({ has: page.locator(".session-row-title") });
    await page.mouse.click(probe.x, probe.top + 0.5);
    await flipped(titleOf(probe.id), "aria-current", null, "a click on the first pixel row of a session row must select it");
    const other = await page.locator(".session-row:not(.is-active)").first().getAttribute("data-session-id");
    const otherBox = await rowOf(other).boundingBox();
    await page.mouse.click(probe.x, otherBox.y + otherBox.height - 0.5);
    await flipped(titleOf(other), "aria-current", null, "a click on the last pixel row of a session row must select it");
    // While renaming, an input takes the title's place; the stretched hit area must not cover it.
    const box = await rowOf(probe.id).boundingBox();
    await page.mouse.dblclick(probe.x, box.y + 0.5);
    const input = rowOf(probe.id).locator("input");
    await input.waitFor({ timeout: 5000 }).catch(() => assert.fail("a double click on the first pixel row of a session row must start renaming"));
    assert.ok(await input.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element === document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }), "the rename input must not be covered");
    console.log("PASS session row: the title button takes clicks over the full 30px row height, and not beyond it");
    await page.context().close();
  }

  // 4. The off track is close to the page colour; the outline is what makes the control visible.
  for (const theme of ["light", "dark"]) {
    const page = await open(`/__control-bounds?view=switches&theme=${theme}`, 480);
    await page.getByRole("switch").first().waitFor();
    const rows = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      // Canvas resolves any CSS colour syntax to sRGB bytes; painting `over` on `under` also blends a translucent colour.
      const paint = (under, over) => {
        context.clearRect(0, 0, 1, 1);
        for (const colour of [under, over]) if (colour) { context.fillStyle = colour; context.fillRect(0, 0, 1, 1); }
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const luminance = ([r, g, b]) => [r, g, b]
        .map((channel) => channel / 255)
        .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      const contrast = (a, b) => {
        const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (high + 0.05) / (low + 0.05);
      };
      // box-shadow is a comma list; the 1px inset layer is the outline.
      const outlineColour = (element) => getComputedStyle(element).boxShadow
        .split(/,(?![^(]*\))/)
        .map((layer) => layer.trim().match(/^(.+?)\s+0px\s+0px\s+0px\s+1px\s+inset$/)?.[1])
        .find(Boolean) ?? null;
      return [...document.querySelectorAll("[data-backdrop]")].map((row) => {
        const backdrop = getComputedStyle(row).backgroundColor;
        const [off, on] = row.querySelectorAll('[role="switch"]');
        const offOutline = outlineColour(off);
        const onOutline = outlineColour(on);
        return {
          backdrop: row.dataset.backdrop,
          offOutline,
          offContrast: offOutline ? contrast(paint(backdrop, offOutline), paint(null, backdrop)) : 0,
          onOutlineAlpha: onOutline ? paint(null, onOutline)[3] : 0,
        };
      });
    });
    assert.equal(rows.length, BACKDROP_TOKENS.length);
    for (const row of rows) {
      assert.ok(row.offContrast >= 3, `${theme}: off switch outline on ${row.backdrop} is ${row.offContrast.toFixed(2)}:1 (${row.offOutline})`);
      assert.equal(row.onOutlineAlpha, 0, `${theme}: on switch on ${row.backdrop} must not show an outline`);
    }
    const lowest = rows.reduce((min, row) => (row.offContrast < min.offContrast ? row : min));
    console.log(`PASS switch ${theme}: off outline ≥ 3:1 on ${rows.length} backdrops (lowest ${lowest.offContrast.toFixed(2)}:1 on ${lowest.backdrop})`);
    await page.context().close();
  }
} finally {
  await browser?.close();
  await server.close();
}
