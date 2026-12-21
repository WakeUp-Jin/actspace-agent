/**
 * 可访问性检查：截图比对的那几个场景，浅色、深色各跑一遍 axe-core，查能自动判断的问题：
 * 文字对比度、角色和 ARIA 属性配不配、可访问名称、地标和标题结构。
 * 存量问题记在仓库根的 scripts/a11y-baseline.json（规则 › 场景-主题 › 元素数），数只许减：多出一处就失败。
 *
 *   pnpm --filter @actspace/desktop test:a11y              检查
 *   pnpm --filter @actspace/desktop test:a11y --update     把基线改成现在的数：修掉一批之后收紧用，调大会被 pnpm check:guard-data 拦下
 *   后面跟场景名只跑这几个：test:a11y settings sidebar
 *
 * axe 看的是这一刻的 DOM 和样式。焦点顺序、键盘能不能走通、读屏实际读出什么，它查不到，见 docs/FRONTEND_VERIFICATION.md。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareWithBaseline, rewriteBaseline, totalOf } from "./a11y-baseline.mjs";
import { pickScenes, SCENES, stableScreenshot, startScenes, THEMES } from "./browser-scenes.mjs";

const require = createRequire(import.meta.url);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const baselinePath = join(repoRoot, "scripts", "a11y-baseline.json");
const baselineName = relative(repoRoot, baselinePath);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const axeLocale = JSON.parse(readFileSync(require.resolve("axe-core/locales/zh_CN.json"), "utf8"));
const IMPACT = { minor: "轻微", moderate: "中等", serious: "严重", critical: "致命" };

const args = process.argv.slice(2);
const update = args.includes("--update");
const names = args.filter((arg) => !arg.startsWith("--"));
const unknownFlags = args.filter((arg) => arg.startsWith("--") && arg !== "--update");
if (unknownFlags.length > 0) {
  console.error(`不认识的参数：${unknownFlags.join(" ")}`);
  process.exit(2);
}
let scenes;
try {
  scenes = pickScenes(names);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

/** 这个页面上违反的规则：`[{ id, impact, help, helpUrl, nodes: [{ target, html, failureSummary }] }]`。 */
async function audit(page) {
  await page.evaluate(axeSource);
  return page.evaluate(async (locale) => {
    window.axe.configure({ locale });
    const { violations } = await window.axe.run(document, { resultTypes: ["violations"] });
    return violations.map(({ id, impact, help, helpUrl, nodes }) => ({
      id,
      impact,
      help,
      helpUrl,
      nodes: nodes.map(({ target, html, failureSummary }) => ({ target: target.flat().join(" "), html, failureSummary })),
    }));
  }, axeLocale);
}

const counts = {};
const found = new Map();
const ran = new Set();
const runner = await startScenes();
try {
  for (const scene of scenes) {
    for (const theme of THEMES) {
      const name = `${scene.name}-${theme}`;
      const page = await runner.open(scene, theme);
      let violations;
      try {
        // 等到画面不再变：淡入到一半的文字会被算成对比度不够。
        await stableScreenshot(page);
        violations = await audit(page);
      } finally {
        await page.context().close();
      }
      ran.add(name);
      for (const violation of violations) {
        (counts[violation.id] ??= {})[name] = violation.nodes.length;
        found.set(`${violation.id} ${name}`, violation);
      }
    }
  }
} finally {
  await runner.close();
}

const known = new Set(SCENES.flatMap((scene) => THEMES.map((theme) => `${scene.name}-${theme}`)));
const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : {};
const { errors, notices } = compareWithBaseline(counts, baseline, ran, known);

if (update) {
  const next = rewriteBaseline(counts, baseline, ran, known);
  writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`${baselineName}：${totalOf(baseline)} → ${totalOf(next)} 处`);
  for (const { rule, name, count, limit } of errors) console.log(`  调大了：${name} 的 ${rule} ${limit} → ${count} 处`);
  for (const notice of notices) console.log(`  收紧了：${notice}`);
  if (errors.length > 0) console.log("调大的这几处 pnpm check:guard-data 会拦下：先想办法修掉，确实修不了再按守卫数据的放宽流程走。");
  process.exit(0);
}

for (const name of ran) {
  const worse = errors.filter((error) => error.name === name);
  console.log(worse.length === 0 ? `PASS ${name}` : `FAIL ${name}：${worse.map(({ rule, count, limit }) => `${rule} ${limit} → ${count} 处`).join("，")}`);
}
for (const { rule, name, count, limit } of errors) {
  const { impact, help, helpUrl, nodes } = found.get(`${rule} ${name}`);
  console.error(`\n${name} › ${rule}（${IMPACT[impact] ?? impact}）：${help}。基线 ${limit} 处，现在 ${count} 处：`);
  for (const node of nodes) {
    console.error(`  ${node.target}`);
    console.error(`    ${node.html.replace(/\s+/g, " ").slice(0, 200)}`);
    for (const line of node.failureSummary.split("\n").map((text) => text.trim()).filter(Boolean)) console.error(`    ${line}`);
  }
  console.error(`  规则说明：${helpUrl}`);
}
if (notices.length > 0) {
  console.log(`\n${baselineName} 可以收紧（跑 pnpm --filter @actspace/desktop test:a11y --update）：`);
  for (const notice of notices) console.log(`- ${notice}`);
}
if (errors.length > 0) {
  console.error(`\n${errors.length} 处比基线多。基线里的数是存量，分不出哪一处是新的，上面列的是这条规则在这个场景里现在的全部。`);
  console.error("把新出现的那一处修掉；它要是这次改动挪过来的老问题，顺手一起修。");
  process.exit(1);
}
console.log(`\n没有比基线多的。${baselineName} 里还记着 ${totalOf(baseline)} 处存量。`);
