/**
 * 查短版的竖屏画幅有没有东西落到平台界面会盖住的地方，或者超出画面。逐帧查，有越界就列出来，退出码是 1。
 *
 *   node scripts/safe-zone.mjs
 *
 * 要让开的三块地方写在 src/short/vertical.css 的 #film.is-portrait 上，这里从页面里读，不另抄一份。
 * 查的是有字的元素、图片，以及自己带底色的块（卡片、胶囊）；铺满整个画面的底、卡片的投影、去点按钮时路过的指针不算。
 * 竖屏和横屏是同一份分镜，所以给横屏改了文案、加了卡片之后，要跑一遍这个。
 */
import { filmById, FPS } from "../src/films.js";
import { launchChrome } from "./lib/chrome.mjs";
import { startComposition } from "./lib/servers.mjs";

const FILM = "short-vertical";
const { title, width, height } = filmById(FILM);

/** 在页面里跑：当前这一帧里看得见的东西各占哪一块（画布上的像素）。被父级裁掉的部分、几乎全透明的东西不算。 */
const visibleBoxes = `(() => {
  const found = [];
  for (const scene of document.querySelectorAll(".scene.is-on")) {
    for (const element of scene.querySelectorAll("*")) {
      const text = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      const picture = element.matches("img, svg") && !element.closest(".pointer");
      const block = !/^(rgba\\(0, 0, 0, 0\\)|transparent)$/.test(getComputedStyle(element).backgroundColor);
      if (!text && !picture && !block) continue;

      let target = element;
      if (text && !block) (target = document.createRange()).selectNodeContents(element);
      let { left, top, right, bottom } = target.getBoundingClientRect();
      if (right - left >= ${width} && bottom - top >= ${height}) continue;

      let opacity = 1;
      for (let node = element; node !== scene; node = node.parentElement) {
        const style = getComputedStyle(node);
        opacity *= Number(style.opacity);
        if (node === element || style.overflow === "visible") continue;
        const clip = node.getBoundingClientRect();
        left = Math.max(left, clip.left);
        top = Math.max(top, clip.top);
        right = Math.min(right, clip.right);
        bottom = Math.min(bottom, clip.bottom);
      }
      if (opacity < 0.05 || right <= left || bottom <= top) continue;

      const name = (element.textContent.trim() || element.getAttribute("class") || element.tagName).replace(/\\s+/g, " ").slice(0, 16);
      found.push({ scene: scene.classList[1].replace("scene-", ""), name, left, top, right, bottom });
    }
  }
  return found;
})()`;

const composition = await startComposition();
const chrome = await launchChrome({ width, height });
const problems = new Map();
try {
  const page = await chrome.newPage({ deviceScaleFactor: 1 });
  await page.goto(`${composition.url}?render=1&film=${FILM}`);
  const { duration } = await page.evaluate("window.__promo.ready");
  const zone = await page.evaluate(`(() => {
    const style = getComputedStyle(document.querySelector("#film"));
    return Object.fromEntries(["safe-top", "safe-bottom", "rail", "rail-top"].map((name) => [name, parseFloat(style.getPropertyValue("--" + name))]));
  })()`);
  if (!Object.values(zone).every(Number.isFinite)) {
    throw new Error("页面上没有读到要让开的地方（src/short/vertical.css 开头的 --safe-top 等四个变量）。");
  }
  const limit = {
    top: zone["safe-top"],
    bottom: height - zone["safe-bottom"],
    right: width - zone.rail,
    railTop: zone["rail-top"],
  };
  const frames = Math.round(duration * FPS);
  console.log(`《${title}》${width}×${height}，${frames} 帧`);
  console.log(
    `要让开：顶部 ${limit.top}px，底部 ${zone["safe-bottom"]}px，右侧 ${zone.rail}px（从 ${limit.railTop}px 往下）`,
  );

  const reach = new Map();
  for (let frame = 0; frame < frames; frame += 1) {
    await page.evaluate(`window.__promo.seek(${frame / FPS})`);
    for (const box of await page.evaluate(visibleBoxes)) {
      const seen = reach.get(box.scene) ?? { top: Infinity, bottom: 0, right: 0 };
      reach.set(box.scene, {
        top: Math.min(seen.top, box.top),
        bottom: Math.max(seen.bottom, box.bottom),
        right: box.bottom > limit.railTop ? Math.max(seen.right, box.right) : seen.right,
      });
      const where = [
        box.top < limit.top && `进了顶部，上沿在 ${Math.round(box.top)}px`,
        box.bottom > limit.bottom && `进了底部，下沿在 ${Math.round(box.bottom)}px`,
        box.right > limit.right &&
          box.bottom > limit.railTop &&
          `进了右侧那一列，右沿 ${Math.round(box.right)}px、下沿 ${Math.round(box.bottom)}px`,
        (box.left < 0 || box.right > width) && "超出画面",
      ].filter(Boolean);
      const key = `${box.scene}「${box.name}」`;
      if (where.length > 0 && !problems.has(key))
        problems.set(key, `第 ${(frame / FPS).toFixed(2)} 秒，${where.join("；")}`);
    }
  }
  for (const [scene, { top, bottom, right }] of reach) {
    console.log(
      `  ${scene.padEnd(8)} 最上 ${Math.round(top)}px，最下 ${Math.round(bottom)}px，${limit.railTop}px 以下最右 ${Math.round(right)}px`,
    );
  }
} finally {
  await chrome.close();
  await composition.close();
}

for (const [key, detail] of problems) console.log(`  ✗ ${key} ${detail}`);
console.log(problems.size > 0 ? `有 ${problems.size} 处越界。` : "每一帧都没有东西落在这三块地方，也没有超出画面。");
process.exitCode = problems.size > 0 ? 1 : 0;
