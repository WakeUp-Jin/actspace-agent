/**
 * 截图比对（test-visual.mjs）和 axe 检查（test-a11y.mjs）共用：起 Vite 开发服务器，打开固定版本的 Chromium，
 * 把一个 mock 场景开到不再变化的状态。
 *
 * 同目录的布局回归用系统的 Chrome；这里不行，截图要逐像素比，三样东西都得是定死的：
 *   浏览器  playwright-core 这个版本配套的 chromium-headless-shell，不跟着系统更新
 *   字体    应用不打包字体，用的是系统字体；这里把随依赖带的两套字体登记到字体栈最前面的名字上
 *   时间    Date 固定在 FIXED_NOW，「3 小时前」这类文字不随运行的时刻变
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fontRoot = join(desktop, "node_modules", "@fontsource-variable");
const FONT_ROUTE = "/__scene-fonts";
const FIXED_NOW = new Date("2026-12-01T10:00:00+08:00");
const INSTALL_BROWSER = "pnpm --filter @actspace/desktop exec playwright-core install chromium-headless-shell";

export const THEMES = ["light", "dark"];

const lastTurn = (page, count) => page.locator("[data-conversation-turn-id]").nth(count - 1).waitFor({ state: "attached" });

/**
 * 每个场景是一个 mock 场景开到某个界面。只收静止的：有流式回放或定时推送的场景，截到哪一帧不一定
 * （stableScreenshot 靠「连着两张一样」判断停下来了，流式输出中途停顿一下就会被它当成停了）。
 * ready 等到这个界面最后出现的那块内容；加场景时同步 docs/FRONTEND_VERIFICATION.md 的表。
 */
export const SCENES = [
  { name: "empty", mock: "empty" },
  // 长会话有 40 轮，打开时只挂载末尾 20 轮（conversation/mounted-turns.ts 的 MOUNTED_TURNS），等的是挂上的这 20 轮。
  { name: "long-session", mock: "long-session", ready: (page) => lastTurn(page, 20) },
  { name: "long-session-480", mock: "long-session", viewport: { width: 480, height: 800 }, ready: (page) => lastTurn(page, 20) },
  { name: "approval-pending", mock: "approval-pending", ready: (page) => page.getByRole("button", { name: "运行", exact: true }).waitFor() },
  { name: "turn-deliverables", mock: "turn-deliverables", ready: (page) => lastTurn(page, 3) },
  { name: "sidebar", mock: "sidebar", ready: (page) => page.getByRole("button", { name: /^展开其余/ }).first().waitFor() },
  {
    name: "settings",
    mock: "empty",
    ready: async (page) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("main", { name: "设置内容" }).waitFor();
    },
  },
];

/**
 * 字体栈里的名字 → 随依赖带的字体。界面字体栈以 -apple-system 开头，等宽字体栈以 SFMono-Regular、SF Mono 开头
 * （src/renderer/appearance/fonts.ts）；网页字体比同名的系统字体优先，所以登记在这几个名字上页面就用不到系统字体。
 * 等宽栈的第二个名字给思源黑体，代码里的中文落到它上面。字体栈改了开头的名字，systemFontsInUse 会查出来。
 */
const FONT_ALIASES = [
  { family: "-apple-system", pkg: "noto-sans-sc", css: ["wght.css"] },
  { family: "SFMono-Regular", pkg: "jetbrains-mono", css: ["wght.css", "wght-italic.css"] },
  { family: "SF Mono", pkg: "noto-sans-sc", css: ["wght.css"] },
];

function fontFaces() {
  const faces = [];
  for (const { family, pkg, css } of FONT_ALIASES) {
    for (const file of css) {
      for (const [, block] of readFileSync(join(fontRoot, pkg, file), "utf8").matchAll(/@font-face\s*\{([^}]*)\}/g)) {
        const field = (name) => block.match(new RegExp(`${name}:\\s*([^;]+);`))[1].trim();
        const [, woff2] = field("src").match(/url\(\.\/files\/([\w.-]+\.woff2)\)/);
        faces.push({
          family,
          source: `url(${FONT_ROUTE}/${pkg}/${woff2}) format("woff2-variations")`,
          descriptors: { style: field("font-style"), weight: field("font-weight"), unicodeRange: field("unicode-range"), display: "block" },
        });
      }
    }
  }
  return faces;
}

/** 选哪些场景：不写就是全部，写了名字就只跑这几个。 */
export function pickScenes(names) {
  if (names.length === 0) return SCENES;
  const unknown = names.filter((name) => !SCENES.some((scene) => scene.name === name));
  if (unknown.length > 0) throw new Error(`没有这个场景：${unknown.join("、")}。有的是：${SCENES.map((scene) => scene.name).join("、")}`);
  return SCENES.filter((scene) => names.includes(scene.name));
}

export async function startScenes() {
  const server = await createServer({
    root: desktop,
    configFile: resolve(desktop, "vite.config.mts"),
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({
      args: [
        // 字形要不要 hinting 默认读系统的 fontconfig：不写这个参数，同一页换一套 fontconfig 配置会差两万多个像素。
        "--font-render-hinting=none",
        // 文字只用灰度抗锯齿，不用 LCD 次像素。去掉它画出来是另一张图，基线是带着它出的。
        "--disable-lcd-text",
        // 保险：不走 GPU 光栅化。手头的机器没有显卡，写不写画出来一样，在有显卡的机器上起不起作用没有验证过。
        "--disable-gpu",
        // 页面局部更新时 Chromium 默认只重画变了的那一小块，圆角边缘的抗锯齿会因此和整块重画时差几个像素，
        // 而哪一块先画、哪一块后补取决于数据到得多快。关掉之后一块区域怎么画只看它最后的内容。
        // 只在模拟「减少动效」时测到过（同一页两次运行差 40 个像素），平时没有；原因是时序，换一台快慢不同的机器说不准。
        "--disable-partial-raster",
      ],
    }).catch((error) => {
      if (!/Executable doesn't exist/.test(String(error))) throw error;
      throw new Error(`还没有装这个版本的 Chromium，先跑：${INSTALL_BROWSER}`);
    });
  } catch (error) {
    await server.close();
    throw error;
  }
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const faces = fontFaces();

  return {
    browserVersion: browser.version(),
    /** 打开一个场景，等它不再变化。用完关掉 `page.context()`。 */
    async open(scene, theme) {
      const context = await browser.newContext({
        viewport: scene.viewport ?? { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
        colorScheme: theme,
      });
      try {
        await context.route(`**${FONT_ROUTE}/**`, (route) => {
          const [, pkg, file] = new URL(route.request().url()).pathname.match(/\/([\w-]+)\/([\w.-]+\.woff2)$/);
          return route.fulfill({ path: join(fontRoot, pkg, "files", file), contentType: "font/woff2" });
        });
        await context.addInitScript(({ faces, theme }) => {
          localStorage.setItem("actspace.appearance.v1", JSON.stringify({ version: 1, theme }));
          for (const face of faces) document.fonts.add(new FontFace(face.family, face.source, face.descriptors));
        }, { faces, theme });
        const page = await context.newPage();
        const crashes = [];
        page.on("pageerror", (error) => crashes.push(String(error)));
        await page.clock.setFixedTime(FIXED_NOW);
        await page.goto(`${origin}/?mock=${scene.mock}`);
        await page.getByRole("textbox", { name: "消息输入框" }).waitFor();
        // mock 数据里有一条插件回退记录，启动后会弹一条 12 秒后自己消失的提示；截图里有没有它取决于截得多快，先关掉。
        await page.getByRole("button", { name: "关闭插件提示" }).click();
        await scene.ready?.(page);
        await settle(page);
        if (crashes.length > 0) throw new Error(`页面里有没接住的异常：${crashes.join("；")}`);
        return page;
      } catch (error) {
        await context.close();
        throw error;
      }
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}

/** 懒加载的模块和字体都到齐。字体是用到哪个字才去取哪一段，取回来重排后可能又要取下一段，所以要转到不再有新的为止。 */
async function settle(page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    for (let round = 0; round < 100; round++) {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      if (document.fonts.status === "loaded") return;
    }
    throw new Error("字体一直在加载");
  });
}

/**
 * 连着两张一样才算数：入场动画、异步到的内容会让前几张不一样。一直不一样说明这个场景不是静止的；
 * 反过来不成立，流式输出两段之间停得比 150ms 久，这里也会当成停了。
 */
export async function stableScreenshot(page) {
  const shoot = () => page.screenshot({ animations: "disabled", caret: "hide", scale: "css" });
  let previous = await shoot();
  for (let attempt = 0; attempt < 20; attempt++) {
    await page.waitForTimeout(150);
    const next = await shoot();
    if (next.equals(previous)) return next;
    previous = next;
  }
  throw new Error("连着 20 张截图都不一样：这个场景里有一直在动的东西，不适合做截图比对");
}

/**
 * 页面上每一段文字实际用的字体都得是这里带的。落到系统字体上的字，换一台机器画出来就不一样。
 * 返回用到的系统字体：`["字体名（出现在：元素和它的文字）"]`，没有就是空数组。
 */
export async function systemFontsInUse(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const withText = [];
    const pending = [root];
    while (pending.length > 0) {
      const node = pending.pop();
      const children = node.children ?? [];
      const text = children.filter((child) => child.nodeType === 3).map((child) => child.nodeValue).join("").trim();
      if (node.nodeType === 1 && text) withText.push({ nodeId: node.nodeId, label: `<${node.localName}> ${text.slice(0, 30)}` });
      pending.push(...children);
    }
    const found = new Map();
    // getPlatformFontsForNode 只看这个节点往下两层，所以有文字的元素逐个问。
    await Promise.all(withText.map(async ({ nodeId, label }) => {
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      for (const font of fonts) if (!font.isCustomFont && !found.has(font.familyName)) found.set(font.familyName, label);
    }));
    return [...found].map(([family, label]) => `${family}（出现在：${label}）`);
  } finally {
    await cdp.detach();
  }
}
