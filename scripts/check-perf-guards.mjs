#!/usr/bin/env node
// 守住「做过的性能优化不被悄悄丢掉」（`pnpm check:perf-guards`）。
// scripts/perf-guards.json 给每项做完的优化登记守卫它的测试：优化被改没了，这些测试会失败。
// 这里检查登记的测试还在、还在跑：
//   1. 测试文件存在，里面没有 `.only`，也没有整组跳过或按条件才跑的 describe；
//   2. 写了 name 的，文件里有标题含这段文字的用例，而且它不是 skip / todo / skipIf / runIf；
//   3. 没写 name 的（整个文件都是守卫，比如规模测试），文件里有用例，且没有无条件跳过的。
// 守卫只能新增或加强。删掉一条、换成更松的断言之前先问用户，见 docs/coding-standards/perf-memory-conventions.md 第 9 条。
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { testGates } from "./check-test-suite.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GATED = /\.(skip|todo|skipIf|runIf|only|fails)\b/;

/** 标题含 name 的用例：`"runs"` 有一个会跑，`"gated"` 找到了但都被跳过或带条件，`null` 没找到。 */
export function guardState(source, name) {
  let state = null;
  for (let at = source.indexOf(name); at !== -1; at = source.indexOf(name, at + 1)) {
    const gated = caseGated(source, at);
    if (gated === null) continue;
    if (!gated) return "runs";
    state = "gated";
  }
  return state;
}

/** `at` 处的文字如果在一个用例的标题里，返回这个用例是不是被跳过或带了条件；不在标题里返回 null。 */
function caseGated(source, at) {
  const lineStart = source.lastIndexOf("\n", at) + 1;
  // 标题里可以有别的引号，所以从近到远把同一行里的引号都试一遍，看哪个是标题的开头。
  for (let quote = at - 1; quote >= lineStart; quote--) {
    if (!`"'\``.includes(source[quote])) continue;
    let index = quote - 1;
    while (index >= 0 && /\s/.test(source[index])) index--;
    if (source[index] !== "(") continue;
    index--;
    // `it.each(表)(标题`、`it.skipIf(条件)(标题`：跳过前面那对括号。
    if (source[index] === ")") {
      for (let depth = 0; index >= 0; index--) {
        if (source[index] === ")") depth++;
        else if (source[index] === "(" && --depth === 0) break;
      }
      index--;
    }
    const call = /(?<![.\w$])(?:it|test)((?:\.\w+)*)$/.exec(source.slice(Math.max(0, index - 80), index + 1));
    if (!call) continue;
    // node:test 把跳过写在标题后面的选项里：`test("标题", { skip: … }, () => {})`。
    const options = source.slice(source.indexOf(source[quote], at) + 1).slice(0, 200).split(/=>|\bfunction\b/)[0];
    return GATED.test(call[1]) || /\b(skip|todo)\s*:/.test(options);
  }
  return null;
}

/** 清单里所有守卫测试的文件。 */
export function guardFiles(registry) {
  return [...new Set(registry.guards.flatMap((guard) => (guard.tests ?? []).map((entry) => entry.file)))].sort();
}

/** 返回问题列表；空列表就是通过。`read(path)` 读不到返回 null。 */
export function checkPerfGuards(registry, read) {
  const problems = [];
  const ids = new Set();
  for (const guard of registry.guards) {
    const label = `守卫 ${guard.id ?? "（没有 id）"}`;
    if (!guard.id?.trim() || !guard.what?.trim()) problems.push(`${label}：要写 id 和 what（这项优化做了什么）`);
    if (ids.has(guard.id)) problems.push(`${label}：id 重复`);
    ids.add(guard.id);
    if (!Array.isArray(guard.tests) || guard.tests.length === 0) { problems.push(`${label}：没有登记测试。没有测试守着的优化迟早会丢`); continue; }
    for (const { file, name } of guard.tests) {
      const source = read(file);
      if (source === null) { problems.push(`${label}：${file} 不存在。守卫测试被删或改名了：把它恢复，或把等价的测试登记进来；确实要放弃这条守卫，先问用户`); continue; }
      const gates = testGates(source);
      if (gates.only > 0) problems.push(`${label}：${file} 里有 .only，守卫用例可能不会跑`);
      if (/\bdescribe(?:\.\w+)*\.(skip|todo|skipIf|runIf)\b/.test(source)) problems.push(`${label}：${file} 里有整组跳过或按条件才跑的 describe，守卫用例要无条件跑`);
      if (name === undefined) {
        if (!/\b(?:it|test)(?:\.each\b[^\n]*)?\(/.test(source)) problems.push(`${label}：${file} 里没有用例`);
        else if (gates.skipped > 0) problems.push(`${label}：${file} 整个文件都是守卫，但里面有 ${gates.skipped} 处无条件跳过`);
        continue;
      }
      const state = guardState(source, name);
      if (state === null) problems.push(`${label}：${file} 里找不到标题含「${name}」的用例。用例被删或改名了：恢复它，或者把清单改成新标题（断言不能变松）`);
      else if (state === "gated") problems.push(`${label}：${file} 的「${name}」被跳过或带了条件，守卫用例要无条件跑`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const read = (file) => { try { return readFileSync(join(repoRoot, file), "utf8"); } catch { return null; } };
  const registry = JSON.parse(read("scripts/perf-guards.json"));
  const problems = checkPerfGuards(registry, read);
  if (problems.length > 0) {
    console.error(`性能守卫检查没过（${problems.length} 处）：`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`性能守卫检查通过：${registry.guards.length} 项优化，${guardFiles(registry).length} 个守卫测试文件都在、都在跑`);
}
