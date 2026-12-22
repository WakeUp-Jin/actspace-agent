#!/usr/bin/env node
// 守住「守卫数据只能收紧」（`pnpm check:guard-data`；CI 里是 guard-data.yml 的「守卫数据检查」）。
// 守卫数据是各项检查的存量基线、测试清单、规模测试清单、性能守卫清单和启动预算（GUARD_DATA）。
// 它们记的是现在允许的例外和上限：往松的方向改一处，对应的检查就少管一处，而那项检查自己照样通过，
// 所以要另外比一次。这里把目标分支上的每份数据和当前的比，列出变松的地方：
//   计数基线      某个文件（可访问性基线里是某条规则在某个场景）的数变大，或多出一个
//   例外名单      多了一条
//   测试清单      多了一条跳过、只能手动打开的开关、平台没覆盖或没有测试的登记
//   规模测试清单  少了一个入口或它的规模测试，多了一条「还没有规模测试」
//   性能守卫清单  少了一条守卫，或守卫下少了一个登记的用例
//   启动预算      上限变大，允许的第三方包变多，必须懒加载的 chunk 变少，只该有一份的库少了一个或换了用来数它的文字
//   另外          整份数据被删，本脚本被改
// 跟着文件改名挪了位置的条目不算放宽，新增一份守卫数据也不算。规则看不懂的改动按放宽报。
// 有放宽就以 1 退出。确实要放宽：先得到用户同意，在 PR 说明里写明，再由维护者给 PR 加上 APPROVAL_LABEL 标签；
// CI 里由加标签触发的那一次运行带 --approved，照样列出清单，但通过。
// 本文件不 import 仓库里的其他文件：CI 把目标分支上的这一份拷到仓库外运行，PR 改了它也不能给自己放行。
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 各项检查的存量基线、清单和预算。 */
export const GUARD_DATA = /^scripts\/([\w-]+-(baseline|manifest|coverage|budget)|perf-guards)\.json$/;
/** 维护者用来放行的 PR 标签。.github/workflows/guard-data.yml 里写的是同一个名字。 */
export const APPROVAL_LABEL = "允许放宽守卫";
const SELF = "scripts/check-guard-data.mjs";

/**
 * 每份守卫数据怎么算放宽：`(目标分支上的, 当前的, moved) => 放宽的条目`。
 * moved 把目标分支上的文件路径换成它在这次改动里改名后的路径。新增一份守卫数据时在这里登记。
 */
export const RULES = {
  // 键是「规则 › 场景-主题」，不是文件路径，没有改名要认。
  "scripts/a11y-baseline.json": counts([]),
  "scripts/hot-path-reads-baseline.json": counts([""]),
  "scripts/native-button-baseline.json": counts(["apps/desktop/src/renderer/"]),
  "scripts/spacing-literal-baseline.json": counts(["apps/desktop/src/renderer/", "apps/web/src/"]),
  "scripts/plugin-identity-baseline.json": pluginIdentity,
  "scripts/test-suite-manifest.json": testSuiteManifest,
  "scripts/scale-test-coverage.json": scaleCoverage,
  "scripts/perf-guards.json": perfGuards,
  "scripts/startup-budget.json": budget((section) => (Object.hasOwn(STARTUP_BUDGET, section) ? STARTUP_BUDGET[section] : undefined)),
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function list(value, where) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${where} 不是数组`);
  return value;
}

function record(value, where) {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} 不是对象`);
  return value;
}

function text(value, where) {
  if (typeof value !== "string" || value === "") throw new Error(`${where} 不是字符串`);
  return value;
}

/** 规则不认识的字段：没动就不管；动了说不清方向，按放宽报。 */
function unknownFields(base, head, known, prefix = "") {
  return [...new Set([...Object.keys(base), ...Object.keys(head)])]
    .filter((key) => !known.includes(key) && !same(base[key], head[key]))
    .map((key) => `${prefix}${key}：脚本不认识这个字段，说不清是不是放宽`);
}

/** 计数基线：`{文件: 数}`，文件的上面或下面可以再套一层。roots 是文件路径相对的目录，基线里的路径不从仓库根写起时用来认改名。 */
function counts(roots) {
  return (base, head, moved) => {
    const rename = (key) => {
      for (const root of roots) {
        const to = moved(root + key);
        if (to !== root + key && to.startsWith(root)) return to.slice(root.length);
      }
      return key;
    };
    const [before, after] = [leaves(base, rename), leaves(head)];
    const items = [];
    for (const [key, count] of after) {
      const was = before.get(key) ?? 0;
      if (count > was) items.push(was === 0 ? `${key}：新增 ${count} 处` : `${key}：${was} → ${count} 处`);
    }
    const total = (map) => [...map.values()].reduce((sum, count) => sum + count, 0);
    return { items, note: `整份合计 ${total(before)} → ${total(after)} 处` };
  };
}

function leaves(value, rename = (key) => key, path = [], out = new Map()) {
  const where = path.join(" › ");
  if (typeof value === "number" && Number.isFinite(value)) out.set(where, (out.get(where) ?? 0) + value);
  else for (const [key, child] of Object.entries(record(value ?? null, where || "顶层"))) leaves(child, rename, [...path, rename(key)], out);
  return out;
}

/** 身份检查的例外名单：`[{ rule, file, name, reason }]`。 */
function pluginIdentity(base, head, moved) {
  const key = (entry, rename = (file) => file) => `${text(entry?.rule, "rule")} ${rename(text(entry?.file, "file"))} ${text(entry?.name, "name")}`;
  const known = new Set(list(base, "名单").map((entry) => key(entry, moved)));
  return list(head, "名单").filter((entry) => !known.has(key(entry))).map((entry) => `多了一条例外：${entry.file} 的 ${entry.name}（${entry.rule}）`);
}

/** 测试清单：四张登记表，每多一条就多一处「写了但不跑」。 */
function testSuiteManifest(base, head, moved) {
  const items = unknownFields(base, head, ["skipped", "envGates", "platformUncovered", "noTests"]);

  const skipped = new Map(list(base.skipped, "skipped").map((entry) => [moved(text(entry?.file, "skipped 的 file")), entry.count]));
  for (const entry of list(head.skipped, "skipped")) {
    const was = skipped.get(text(entry?.file, "skipped 的 file"));
    if (was === undefined) items.push(`skipped 多了 ${entry.file}（${entry.count} 处无条件跳过）`);
    else if (!(entry.count <= was)) items.push(`skipped 的 ${entry.file}：${was} → ${entry.count} 处无条件跳过`);
  }

  // 写了 enabledIn 的开关有 workflow 打开，用例在 CI 里会跑；其余的只能手动打开。
  const gates = new Map(list(base.envGates, "envGates").map((entry) => [text(entry?.name, "envGates 的 name"), entry]));
  for (const entry of list(head.envGates, "envGates")) {
    const was = gates.get(text(entry?.name, "envGates 的 name"));
    if (entry.enabledIn) continue;
    if (!was) items.push(`envGates 多了只能手动打开的 ${entry.name}`);
    else if (was.enabledIn) items.push(`envGates 的 ${entry.name}：原来由 ${was.enabledIn} 打开，现在只能手动打开`);
  }

  const platform = (entry, rename = (file) => file) => `${rename(text(entry?.file, "platformUncovered 的 file"))}（${text(entry?.platform, "platformUncovered 的 platform")}）`;
  const uncovered = new Set(list(base.platformUncovered, "platformUncovered").map((entry) => platform(entry, moved)));
  for (const entry of list(head.platformUncovered, "platformUncovered")) if (!uncovered.has(platform(entry))) items.push(`platformUncovered 多了 ${platform(entry)}`);

  const empty = new Set(list(base.noTests, "noTests").map((entry) => text(entry?.package, "noTests 的 package")));
  for (const entry of list(head.noTests, "noTests")) if (!empty.has(text(entry?.package, "noTests 的 package"))) items.push(`noTests 多了 ${entry.package}`);
  return items;
}

/** 规模测试清单：entries 是有规模测试的高频路径入口，pending 是还没有规模测试的文件。 */
function scaleCoverage(base, head, moved) {
  const items = unknownFields(base, head, ["entries", "pending"]);
  const entries = new Map(list(head.entries, "entries").map((entry) => [text(entry?.source, "entries 的 source"), list(entry.tests, "entries 的 tests")]));
  for (const entry of list(base.entries, "entries")) {
    const source = moved(text(entry?.source, "entries 的 source"));
    const tests = entries.get(source);
    if (!tests) { items.push(`entries 少了 ${source}`); continue; }
    for (const test of list(entry.tests, "entries 的 tests").map(moved)) if (!tests.includes(test)) items.push(`entries 的 ${source} 少了规模测试 ${test}`);
  }
  const pending = new Set(Object.keys(record(base.pending, "pending")).map(moved));
  for (const file of Object.keys(record(head.pending, "pending"))) if (!pending.has(file)) items.push(`pending 多了 ${file}（登记为还没有规模测试）`);
  return items;
}

/** 性能守卫清单：`{ guards: [{ id, what, tests: [{ file, name? }] }] }`。 */
function perfGuards(base, head, moved) {
  const items = unknownFields(base, head, ["guards"]);
  const label = (test, rename = (file) => file) => {
    const file = rename(text(test?.file, "tests 的 file"));
    return test.name === undefined ? `${file}（整个文件）` : `${file}「${text(test.name, "tests 的 name")}」`;
  };
  const guards = new Map(list(head.guards, "guards").map((guard) => [text(guard?.id, "guards 的 id"), list(guard.tests, "guards 的 tests").map((test) => label(test))]));
  for (const guard of list(base.guards, "guards")) {
    const id = text(guard?.id, "guards 的 id");
    const now = guards.get(id);
    if (!now) { items.push(`少了守卫 ${id}（${guard.what}）`); continue; }
    const was = list(guard.tests, "guards 的 tests").map((test) => label(test, moved));
    const fresh = now.filter((test) => !was.includes(test));
    for (const test of was.filter((entry) => !now.includes(entry))) items.push(`守卫 ${id} 不再登记 ${test}${fresh.length > 0 ? `，新登记的是 ${fresh.join("、")}` : ""}`);
  }
  return items;
}

/**
 * 预算的一个字段往哪边算放宽：max 是上限，allow 是允许出现的名单，keep 是必须留着的名单，
 * markers 是「名字 → 用来认它的一段文字」，名字必须留着；文字换了说不清方向，按放宽报。
 */
function budgetField(kind, was, now, where) {
  if (now === undefined) return [`${where} 没了`];
  if (kind === "max") return typeof now === "number" && now <= was ? [] : [`${where}：上限 ${was} → ${now}`];
  if (kind === "allow") return list(now, where).filter((name) => !list(was, where).includes(name)).map((name) => `${where} 多了 ${name}`);
  if (kind === "markers") {
    const [before, after] = [record(was, where), record(now, where)];
    return Object.keys(before).filter((name) => after[name] !== before[name])
      .map((name) => after[name] === undefined ? `${where} 少了 ${name}` : `${where} 的 ${name}：用来数它的文字换了，要确认新的这段只有这个库里有`);
  }
  return list(was, where).filter((name) => !list(now, where).includes(name)).map((name) => `${where} 少了 ${name}`);
}

/** 预算：`{ 段: { 字段: 值 } }`。fieldsOf 给出一段里每个字段是哪一种，不认识的段返回 undefined。 */
function budget(fieldsOf) {
  return (base, head) => {
    const sections = [...new Set([...Object.keys(record(base, "顶层")), ...Object.keys(record(head, "顶层"))])].filter((section) => fieldsOf(section));
    const items = unknownFields(base, head, sections);
    for (const section of sections) {
      // 目标分支上没有的是新加的一段，多管了一处。
      if (base[section] === undefined) continue;
      const [fields, before, after] = [fieldsOf(section), record(base[section], section), record(head[section], section)];
      items.push(...unknownFields(before, after, Object.keys(fields), `${section}.`));
      for (const [field, kind] of Object.entries(fields)) if (before[field] !== undefined) items.push(...budgetField(kind, before[field], after[field], `${section}.${field}`));
    }
    return items;
  };
}

/** 渲染端和 Web 端的首屏各一段，字段相同：JS 和 CSS 的上限，必须懒加载的 chunk，只该有一份的库。 */
const FRONTEND_BUDGET = { initialJsBytes: "max", initialCssBytes: "max", lazyChunks: "keep", singleCopy: "markers" };

/** Host 和桌面主进程各一段，字段相同：启动时加载的模块数、自己的代码和第三方代码的上限，允许加载的第三方包。 */
const PROCESS_BUDGET = { modules: "max", ownBytes: "max", externalBytes: "max", externalPackages: "allow" };

/** 启动预算（check-startup-budget.mjs）：Host 就绪前、桌面主进程到输入框能用之前加载的代码，两个前端的首屏。 */
const STARTUP_BUDGET = {
  host: PROCESS_BUDGET,
  desktopMain: PROCESS_BUDGET,
  renderer: FRONTEND_BUDGET,
  web: FRONTEND_BUDGET,
};

/**
 * 逐份比对，返回放宽了的地方：`[{ file, items, note? }]`。
 * files 是两边出现过的守卫数据；readBase / readHead 读一个文件在目标分支上、在当前的内容，没有这个文件返回 null；
 * moved 把目标分支上的文件路径换成它改名后的路径。
 */
export function loosened({ files, readBase, readHead, moved = (file) => file }) {
  const found = [];
  for (const file of [...new Set(files)].sort()) {
    const [before, after] = [readBase(file), readHead(file)];
    // 目标分支上没有的是新增的守卫数据，不算放宽；内容没变的不用看。
    if (before === null || before === after) continue;
    let items;
    let note;
    if (after === null) items = ["整份删掉了"];
    else if (!RULES[file]) items = [`${SELF} 的 RULES 里没有登记这份数据怎么算放宽，先补上`];
    else {
      try {
        const result = RULES[file](JSON.parse(before), JSON.parse(after), moved);
        ({ items, note } = Array.isArray(result) ? { items: result } : result);
      } catch (error) {
        items = [`比不了（${error.message}）：结构和脚本认识的不一样，说不清是不是放宽`];
      }
    }
    if (items.length > 0) found.push({ file, items, ...(note ? { note } : {}) });
  }
  const [selfBefore, selfAfter] = [readBase(SELF), readHead(SELF)];
  if (selfBefore !== null && selfBefore !== selfAfter) {
    found.push({ file: SELF, items: [selfAfter === null ? "判断放宽的脚本被删了" : "判断放宽的脚本改了（合并之后才生效，这次仍按目标分支上的那份判断）"] });
  }
  return found;
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/** 从 git 和工作区读出 loosened 要的东西。base 是目标分支上的提交；「当前」是工作区，没提交的改动也算。 */
export function readRepo(root, base) {
  // 要读的文件都直接在 scripts/ 下。目标分支上有的文件读不出来就让它抛错：当成「没有」的话，放宽会被看成新增而漏过去。
  const atBase = new Set(git(root, ["ls-tree", "--name-only", base, "scripts/"]).split("\n"));
  const readBase = (file) => atBase.has(file) ? git(root, ["show", `${base}:${file}`]) : null;
  const readHead = (file) => { try { return readFileSync(join(root, file), "utf8"); } catch { return null; } };
  const files = [...atBase, ...readdirSync(join(root, "scripts")).map((name) => `scripts/${name}`)].filter((file) => GUARD_DATA.test(file));
  const renames = new Map();
  const fields = git(root, ["diff", "--name-status", "-z", "-M", "--diff-filter=R", base, "--"]).split("\0");
  for (let at = 0; at + 2 < fields.length; at += 3) renames.set(fields[at + 1], fields[at + 2]);
  return { files, readBase, readHead, moved: (file) => renames.get(file) ?? file };
}

/** 和谁比：写了 --base 就是它；没写用和 origin/main（没有就用本地 main）的分叉点，只看这条分支自己改了什么。 */
function resolveBase(root, ref) {
  if (ref) {
    try { return { base: git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim(), label: ref }; } catch { throw new Error(`找不到提交 ${ref}`); }
  }
  for (const main of ["origin/main", "main"]) {
    try { return { base: git(root, ["merge-base", "HEAD", main]).trim(), label: `${main} 的分叉点` }; } catch { /* 试下一个 */ }
  }
  throw new Error("找不到 origin/main 或 main，用 --base <提交或分支> 指明和谁比");
}

/** GitHub Actions 的批注：挂在这次运行上，PR 的检查页里不用翻日志就能看到。 */
function annotate(found, approved) {
  const encode = (value) => value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  for (const { file, items, note } of found) {
    const title = approved ? "守卫数据放宽了（已放行）" : "守卫数据放宽了";
    console.log(`::${approved ? "warning" : "error"} file=${file},title=${title}::${encode([...items, ...(note ? [note] : [])].join("\n"))}`);
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const approved = args.includes("--approved");
  const baseAt = args.indexOf("--base");
  let found;
  let label;
  try {
    if (baseAt !== -1 && !args[baseAt + 1]) throw new Error("--base 后面要写一个提交或分支");
    const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    const resolved = resolveBase(root, baseAt === -1 ? null : args[baseAt + 1]);
    label = `${resolved.label} ${resolved.base.slice(0, 8)}`;
    found = loosened(readRepo(root, resolved.base));
  } catch (error) {
    console.error(`守卫数据检查没跑成：${error.message}`);
    process.exit(2);
  }
  const total = found.reduce((sum, { items }) => sum + items.length, 0);
  if (total === 0) {
    console.log(`守卫数据没有放宽（和 ${label} 比）`);
    process.exit(0);
  }
  const print = approved ? console.log : console.error;
  print(approved
    ? `守卫数据放宽了 ${total} 处（和 ${label} 比），维护者已经用「${APPROVAL_LABEL}」标签放行：`
    : `守卫数据放宽了 ${total} 处（和 ${label} 比）：`);
  for (const { file, items, note } of found) {
    print(file);
    for (const item of items) print(`- ${item}`);
    if (note) print(`  ${note}`);
  }
  if (!approved) {
    print("这些数据只能收紧。先想办法不放宽；确实要放宽，先得到用户同意，在 PR 说明里写明放宽了什么、为什么，");
    print(`再由维护者给 PR 加上「${APPROVAL_LABEL}」标签（已经有这个标签就去掉再加一次：放行只对加标签时的那个提交有效）。`);
    print(`CI 用目标分支上的 ${SELF} 判断，改这个脚本不会让本 PR 通过。`);
  }
  if (process.env.GITHUB_ACTIONS === "true") annotate(found, approved);
  process.exit(approved ? 0 : 1);
}
