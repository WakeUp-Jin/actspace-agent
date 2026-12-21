/**
 * 截图比对：几个核心 mock 场景在浅色、深色下各截一张，和 scripts/visual-baseline/ 里的基线逐像素比。
 * 布局回归查的是「量得出来的数」（位移、出界、裁切），这里查的是「看起来变没变」：颜色、间距、字重、图标。
 *
 *   pnpm --filter @actspace/desktop test:visual                 比对；不一样的图写到 tmp/visual/
 *   pnpm --filter @actspace/desktop test:visual --update        把不一样的基线换成现在的样子（先看过 tmp/visual/ 里的图）
 *   pnpm --filter @actspace/desktop test:visual --accept <目录>  把 CI 画的图收成基线：目录是 artifact「visual-diff」解开的位置
 *   后面跟场景名只跑这几个：test:visual settings sidebar
 *
 * 基线只认 Linux x64：同一个浏览器在 macOS、Windows 上画字的方式不同，逐像素比不了。
 * 在这两个平台上改了界面，靠 CI 比，基线用 --accept 从 CI 的 artifact 里收。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pickScenes, SCENES, stableScreenshot, startScenes, systemFontsInUse, THEMES } from "./browser-scenes.mjs";
import { compareImages } from "./visual-compare.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baselineDir = join(desktop, "scripts", "visual-baseline");
const outputDir = join(desktop, "tmp", "visual");
const show = (path) => relative(resolve(desktop, "../.."), path);
const ACCEPT = (runId) => [
  `  gh run download ${runId} -n visual-diff -D <目录>`,
  "  pnpm --filter @actspace/desktop test:visual --accept <目录>",
];

const args = process.argv.slice(2);
const acceptAt = args.indexOf("--accept");
if (acceptAt !== -1) accept(args[acceptAt + 1]);
const update = args.includes("--update");
const names = args.filter((arg) => !arg.startsWith("--"));
const unknownFlags = args.filter((arg) => arg.startsWith("--") && arg !== "--update");
if (unknownFlags.length > 0) {
  console.error(`不认识的参数：${unknownFlags.join(" ")}`);
  process.exit(2);
}
if (process.platform !== "linux" || process.arch !== "x64") {
  console.error(`截图基线是在 Linux x64 上画的，这台机器（${process.platform} ${process.arch}）画出来的字和它对不上，比不了。`);
  console.error("改了界面就推到 PR 上让 CI 比：「桌面端截图比对与可访问性」不一样时会失败，并把它画的图放进 artifact「visual-diff」。");
  console.error("看过里面的 *.diff.png，确认是想要的变化之后：");
  for (const line of ACCEPT("<那次运行的 id>")) console.error(line);
  console.error("再把换掉的基线一起提交。手边有 Linux x64 的机器时，直接在上面跑 --update。");
  process.exit(2);
}

/** 把 CI 画的图收成基线。不开浏览器，哪个平台都能跑。 */
function accept(from) {
  if (!from || from.startsWith("--")) {
    console.error("--accept 后面写 CI 的 artifact「visual-diff」解开后的目录");
    process.exit(2);
  }
  // pnpm 在 apps/desktop 里跑脚本，相对路径按敲命令时所在的目录算。
  const dir = resolve(process.env.INIT_CWD ?? process.cwd(), from);
  const wanted = new Set(SCENES.flatMap((scene) => THEMES.map((theme) => `${scene.name}-${theme}.actual.png`)));
  const files = existsSync(dir) ? readdirSync(dir).filter((file) => wanted.has(file)).sort() : [];
  if (files.length === 0) {
    console.error(`${dir} 里没有 <场景>-<主题>.actual.png`);
    process.exit(2);
  }
  mkdirSync(baselineDir, { recursive: true });
  for (const file of files) {
    const name = file.slice(0, -".actual.png".length);
    copyFileSync(join(dir, file), join(baselineDir, `${name}.png`));
    console.log(`UPDATED ${name}`);
  }
  console.log(`\n换了 ${files.length} 张基线，在 ${show(baselineDir)}/ 里，和代码改动一起提交。`);
  process.exit(0);
}

/** 文件内容；没有这个文件返回 null。直接读、读不到再说：先问有没有再读，两步之间文件可能变了。 */
function readIfExists(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

let scenes;
try {
  scenes = pickScenes(names);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
rmSync(outputDir, { recursive: true, force: true });
const differing = [];
const strayFonts = [];
const orphans = [];
const updated = [];
const expectedFiles = new Set();
const runner = await startScenes();
// 结果对不上时先看这一行：图是谁画的。
console.log(`Chromium ${runner.browserVersion}，${cpus()[0]?.model ?? "CPU 型号未知"}`);
try {
  for (const scene of scenes) {
    for (const theme of THEMES) {
      const name = `${scene.name}-${theme}`;
      const baseline = join(baselineDir, `${name}.png`);
      expectedFiles.add(`${name}.png`);
      const page = await runner.open(scene, theme);
      let actual;
      let systemFonts;
      try {
        actual = await stableScreenshot(page);
        systemFonts = await systemFontsInUse(page);
      } finally {
        await page.context().close();
      }
      if (systemFonts.length > 0) {
        strayFonts.push(name);
        console.log(`FAIL ${name}：有文字用的是这台机器的系统字体，换一台机器画出来不一样：${systemFonts.join("；")}`);
        continue;
      }
      const expected = readIfExists(baseline);
      const problem = expected ? compareImages(expected, actual) : { reason: "还没有基线" };
      if (problem === null) {
        console.log(`PASS ${name}`);
      } else if (update) {
        mkdirSync(baselineDir, { recursive: true });
        writeFileSync(baseline, actual);
        updated.push(name);
        console.log(`UPDATED ${name}：${problem.reason}`);
      } else {
        differing.push(name);
        mkdirSync(outputDir, { recursive: true });
        writeFileSync(join(outputDir, `${name}.actual.png`), actual);
        if (expected) writeFileSync(join(outputDir, `${name}.expected.png`), expected);
        if (problem.diff) writeFileSync(join(outputDir, `${name}.diff.png`), problem.diff);
        console.log(`FAIL ${name}：${problem.reason}`);
      }
    }
  }
} finally {
  await runner.close();
}

// 场景删了或改了名，基线图要跟着删，不然目录里留着没人比的图。只跑一部分场景时不看。
if (names.length === 0 && existsSync(baselineDir)) {
  for (const file of readdirSync(baselineDir).filter((file) => file.endsWith(".png") && !expectedFiles.has(file))) {
    if (update) {
      rmSync(join(baselineDir, file));
      console.log(`REMOVED ${file}：没有对应的场景`);
    } else {
      orphans.push(file);
      console.log(`FAIL ${file}：没有对应的场景`);
    }
  }
}

if (updated.length > 0) console.log(`\n换了 ${updated.length} 张基线，在 ${show(baselineDir)}/ 里，和代码改动一起提交。`);
if (differing.length > 0) {
  console.error(`\n${differing.length} 张和基线不一样。现在的图、基线和差异在 ${show(outputDir)}/：`);
  console.error("  *.diff.png 里红色的是变了的像素，*.actual.png 是现在的样子，*.expected.png 是基线。");
  console.error("不是想要的变化就改代码；是想要的变化，看过图之后跑 pnpm --filter @actspace/desktop test:visual --update，把换掉的基线一起提交。");
  if (process.env.GITHUB_ACTIONS === "true") {
    console.error("这些图在本次运行的 artifact「visual-diff」里。本机不是 Linux x64、跑不了 --update 时，用它收基线：");
    for (const line of ACCEPT(process.env.GITHUB_RUN_ID)) console.error(line);
  } else {
    console.error("没改界面却每张都不一样：用哪个浏览器由 node_modules 里的 playwright-core 决定，它和锁文件不是一个版本时画出来就不一样，先 pnpm install。");
  }
}
if (orphans.length > 0) console.error(`\n${orphans.length} 张基线没有对应的场景：场景删了或改了名，基线图要跟着删（--update 会删）。`);
if (strayFonts.length > 0) {
  console.error(`\n${strayFonts.length} 张没有比：有文字没落在这里带的字体上。多半是字体栈开头的名字改了（src/renderer/appearance/fonts.ts），`);
  console.error("或者新界面自己写了 font-family；把 scripts/browser-scenes.mjs 里 FONT_ALIASES 登记的名字对上。");
}
if (differing.length + orphans.length + strayFonts.length > 0) process.exit(1);
