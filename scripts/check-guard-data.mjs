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
// 不在数据文件里、效果一样的三种改动也在这里比：
//   例外名单      检查脚本里写死的例外名单（EXCEPTION_LISTS）多了一项
//   检查入口      `test:scripts` 少跑一条命令，scripts/ci.sh 和它调用的 shell 脚本少调用一个脚本
//   perf-allow    packages/、apps/ 的一个源码文件里 `perf-allow: 理由` 注释变多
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

/**
 * 检查脚本里写死的例外名单：`脚本 → 名单的常量名`。只登记多一项就少管一处的名单：允许的例外、整份不查的文件、
 * 不扫描的目录。规则表和必须留着的名单方向相反，不登记。名单里多一个值、条目里的数字变大算放宽。
 * 新增一份例外名单时在这里登记；名字像例外名单却没登记的，scripts/test/guard-data-check.test.mjs 会报。
 */
export const EXCEPTION_LISTS = {
  "scripts/check-core-event-writes.mjs": ["ALLOWED", "SKIP_DIRS"],
  "scripts/check-current-docs.mjs": ["BUILD_ARTIFACTS", "migrationSubjectDocs"],
  "scripts/check-frontend-design-tokens.mjs": ["LITERAL_ALLOWLIST", "CSS_FONT_SIZE_EXEMPT_FILES", "UI_ONLY_ALLOWLIST", "LOOP_ANIMATION_ALLOWLIST"],
  "scripts/check-frontend-theme-colors.mjs": ["LITERAL_ALLOWLIST"],
  "scripts/check-harness-event-contracts.mjs": ["DISPATCH_SKIP", "REGISTRATION_SKIP"],
  "scripts/check-home-layout.mjs": ["SKIPPED_DIRECTORIES", "EXEMPT_FILES", "RECORDED_DATA_DIRECTORIES", "USER_DATA_FILES"],
  "scripts/check-hot-path-reads.mjs": ["SKIP_DIRS"],
  "scripts/check-package-boundaries.mjs": ["exempt", "desktopIpcConsumerCapabilities"],
  "scripts/check-package-cutover.mjs": ["bundlePluginFiles", "pluginReferenceFiles"],
  "scripts/check-path-containment.mjs": ["ALLOWED", "SKIP_DIRS"],
  "scripts/check-plugin-identity.mjs": ["SKIP_DIRS", "SESSION_VALUE_IMPORTS", "SINGLE_INSTANCE_PACKAGES"],
  "scripts/check-renderer-bridge-access.mjs": ["ALLOWED", "BRIDGE_IMPORT_ALLOWED"],
  "scripts/check-scale-test-coverage.mjs": ["SKIP_DIRS"],
  "scripts/check-secrets.sh": ["allow_patterns", "rg_args"],
  "scripts/check-service-access.mjs": ["ALLOWED", "SKIP_DIRS"],
  "scripts/check-test-suite.mjs": ["SAMPLE_SOURCES"],
  "scripts/check-transitional-names.mjs": ["SKIP_DIRS", "EXEMPT_FILES", "ALLOWED"],
  "scripts/check-v2-legacy-removal.mjs": ["allowedCurrentReferences"],
  "scripts/run-script-tests.mjs": ["EXCLUDED"],
  "scripts/run-with-clean-tmp.mjs": ["TOOL_ENTRIES"],
};
/** 名单里的路径相对的目录，用来认改名：多数从仓库根写起，两项前端检查的从渲染端写起，脚本测试的只写文件名。 */
const LIST_ROOTS = ["", "apps/desktop/src/renderer/", "scripts/test/"];

/** 串起各项检查的两个入口：根 package.json 里的这条脚本，和基础检查的 shell 脚本。少一步，那项检查就不再跑。 */
const CHECK_SCRIPT = "test:scripts";
const BASE_CHECKS = "scripts/ci.sh";

/** 高频路径读写检查和规模测试检查会扫描的源码。这两项检查不管带 `perf-allow: 理由` 的行和它的下一行。 */
const ALLOW_SOURCES = /^(packages|apps)\/.+\.[cm]?tsx?$/;
const ALLOW_COMMENT = /perf-allow:\s*\S/;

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

/** 把目标分支上写的一个路径换成文件改名后的写法。roots 是路径相对的目录，路径不从仓库根写起时用来认改名。 */
function renamed(roots, moved) {
  return (key) => {
    for (const root of roots) {
      const to = moved(root + key);
      if (to !== root + key && to.startsWith(root)) return to.slice(root.length);
    }
    return key;
  };
}

/** 计数基线：`{文件: 数}`，文件的上面或下面可以再套一层。roots 是文件路径相对的目录。 */
function counts(roots) {
  return (base, head, moved) => {
    const [before, after] = [leaves(base, renamed(roots, moved)), leaves(head)];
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

/** 注释（JS 的两种和 shell 的 `#`）、字符串、一串字母数字、一段空白各是一个词，其余的一个字符一个词。 */
const WORD = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|[\w$]+|\s+|[\s\S]/g;
const REGEXP_LITERAL = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/\w*/y;

/**
 * 脚本里一份名单写了哪些值：`const 名字 = …`（或 shell 的 `名字=(…)`）里的每个字符串、正则、数字和名字，
 * 一个一条 `{ text }`；对象的字段写成「键: 值」。注释、排版、引号的写法和 `reason` 字段不算。
 * 对象里值是数字的字段另带 `of`（这个对象的其他字段，用来认是哪一条）和 `number`：数字往大了改才算放宽。
 * 脚本里没有这份名单返回 null。只拆词，不执行：CI 里这段源码是 PR 给的，执行它就能替自己放行。
 */
function listValues(source, name, rename = (file) => file) {
  const declared = new RegExp(`^[ \\t]*(?:(?:export\\s+)?(?:const|let|var)\\s+${name}\\s*=(?!=)|${name}=(?=\\())`, "m").exec(source);
  if (!declared) return null;
  const words = [];
  let depth = 0;
  for (let at = declared.index + declared[0].length; at < source.length; ) {
    WORD.lastIndex = at;
    let text = WORD.exec(source)[0];
    const last = words.at(-1);
    // 前面不是一个值、也不是右括号的 `/`，是一个正则的开头。
    if (text === "/" && (!last || (last.mark && !")]}".includes(last.text)))) {
      REGEXP_LITERAL.lastIndex = at;
      text = REGEXP_LITERAL.exec(source)?.[0];
      if (!text) throw new Error(`${name} 里有读不懂的写法`);
      words.push({ text });
    } else if (/^\s/.test(text)) {
      // 括号都合上之后换行，这条声明就写完了。
      if (depth === 0 && words.length > 0 && text.includes("\n")) break;
    } else if (/^["'`]/.test(text)) {
      const inner = rename(text.slice(1, -1));
      words.push({ text: inner.includes('"') ? `'${inner}'` : `"${inner}"` });
    } else if (/^[\w$]/.test(text)) {
      words.push({ text });
    } else if (!/^(\/[/*]|#)/.test(text)) {
      if (text === ";" && depth === 0) break;
      if ("([{".includes(text)) depth += 1;
      if (")]}".includes(text)) depth -= 1;
      words.push({ text, mark: true });
    }
    at += text.length;
  }
  if (depth !== 0) throw new Error(`${name} 的括号没有配上`);
  const values = [];
  // 正在读的每一层对象里已经读到的非数字字段。
  const objects = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (word.mark) {
      if (word.text === "{") objects.push([]);
      if (word.text === "}") objects.pop();
      continue;
    }
    const next = words[at + 1];
    if (!(next?.mark && next.text === ":")) { values.push({ text: word.text }); continue; }
    // 对象的字段：值是一个词就连键一起记；值是一组括号就只记括号里的。
    const key = word.text.replace(/^(["'])(.*)\1$/, "$2");
    const value = words[at + 2];
    at += 1;
    if (!value || value.mark) continue;
    at += 1;
    if (key === "reason") continue;
    const fields = objects.at(-1);
    if (fields && /^\d+$/.test(value.text)) values.push({ text: `${key}: ${value.text}`, number: Number(value.text), key, fields });
    else {
      values.push({ text: `${key}: ${value.text}` });
      fields?.push(`${key}: ${value.text}`);
    }
  }
  return values.map(({ key, fields, ...value }) => fields ? { ...value, of: `${fields.join("，")}：${key}` } : value);
}

/** 检查脚本里登记的例外名单：每份名单多出来的值和变大的数字。换了一条的说不清方向，把少了的一并写出来。 */
function exceptionLists(names, base, head, moved) {
  const items = [];
  const totals = (values) => {
    const sum = new Map();
    for (const value of values) if (value.of !== undefined) sum.set(value.of, (sum.get(value.of) ?? 0) + value.number);
    return sum;
  };
  for (const name of names) {
    const was = listValues(base, name, renamed(LIST_ROOTS, moved));
    // 目标分支上没有的是新加的名单。
    if (was === null) continue;
    const now = listValues(head, name);
    if (now === null) { items.push(`例外名单 ${name} 找不到了（删了、改了名或换了写法），说不清是不是放宽`); continue; }
    const [before, after] = [totals(was), totals(now)];
    const rest = was.filter((value) => value.of === undefined).map((value) => value.text);
    const added = [];
    for (const value of now) {
      // 数字字段：这一条原来就有的，下面按数比；原来没有的，跟着这一条一起算多出来的。
      if (value.of !== undefined) {
        if (!before.has(value.of)) added.push(value.text);
        continue;
      }
      const at = rest.indexOf(value.text);
      if (at === -1) added.push(value.text);
      else rest.splice(at, 1);
    }
    if (added.length > 0) items.push(`例外名单 ${name} 多了：${added.join("、")}${rest.length > 0 ? `（同时少了：${rest.join("、")}）` : ""}`);
    for (const [of, total] of after) if (total > (before.get(of) ?? total)) items.push(`例外名单 ${name} 的 ${of} ${before.get(of)} → ${total}`);
  }
  return items;
}

/** 原来有、现在没有的步骤 → 怎么报。换了写法的说不清方向，把新加的一并写出来。 */
function droppedSteps(was, now) {
  const fresh = now.filter((step) => !was.includes(step));
  const suffix = fresh.length > 0 ? `，新加的是${fresh.map((step) => `「${step}」`).join("、")}` : "";
  return new Map(was.filter((step) => !now.includes(step)).map((step) => [step, `不再跑「${step}」${suffix}`]));
}

/** 一条 package.json 脚本依次跑的每条命令。`pnpm x` 里的 x 是另一条脚本时，换成那条脚本的内容。 */
function scriptSteps(scripts, name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  return text(scripts[name], `scripts 的 ${name}`).split("&&").map((step) => step.trim()).filter(Boolean).flatMap((step) => {
    const inner = /^pnpm (?:run )?([\w:.-]+)$/.exec(step)?.[1];
    return inner !== undefined && Object.hasOwn(scripts, inner) ? scriptSteps(scripts, inner, seen) : [step];
  });
}

/** 根 package.json：`test:scripts` 少跑了哪些命令。 */
function checkScript(base, head) {
  const [before, after] = [record(base.scripts, "scripts"), record(head.scripts, "scripts")];
  if (before[CHECK_SCRIPT] === undefined) return [];
  if (after[CHECK_SCRIPT] === undefined) return [`${CHECK_SCRIPT} 没了`];
  return [...droppedSteps(scriptSteps(before, CHECK_SCRIPT), scriptSteps(after, CHECK_SCRIPT)).values()].map((item) => `${CHECK_SCRIPT} ${item}`);
}

/** 基础检查调用的脚本：ci.sh 和它调用的 shell 脚本里，调用 scripts/ 下某个脚本的每一行 → 这一行写在哪个文件里。 */
function shellSteps(read, file = BASE_CHECKS, steps = new Map(), seen = new Set()) {
  const source = seen.has(file) ? null : read(file);
  seen.add(file);
  for (const line of (source ?? "").split("\n").map((entry) => entry.trim())) {
    const called = line.startsWith("#") ? undefined : /(?:^|[\s"/])scripts\/([\w.-]+\.(?:sh|mjs))/.exec(line)?.[1];
    if (called === undefined) continue;
    if (!steps.has(line)) steps.set(line, file);
    if (called.endsWith(".sh")) shellSteps(read, `scripts/${called}`, steps, seen);
  }
  return steps;
}

/**
 * 逐份比对，返回放宽了的地方：`[{ file, items, note? }]`。
 * files 是两边出现过的守卫数据，sources 是这次改动里碰过 perf-allow 注释的源码文件（改了名的连旧路径一起给）；
 * readBase / readHead 读一个文件在目标分支上、在当前的内容，没有这个文件返回 null；
 * moved 把目标分支上的文件路径换成它改名后的路径。
 */
export function loosened({ files, sources = [], readBase, readHead, moved = (file) => file }) {
  const found = [];
  /** 比一个文件改动前后的内容。headFile 是它现在的路径。 */
  const compare = (file, rule, headFile = file) => {
    const [before, after] = [readBase(file), readHead(headFile)];
    // 目标分支上没有的是新增的，不算放宽；内容没变的不用看。
    if (before === null || before === after) return;
    let items;
    let note;
    if (after === null) items = ["整份删掉了"];
    else {
      try {
        const result = rule(before, after);
        ({ items, note } = Array.isArray(result) ? { items: result } : result);
      } catch (error) {
        items = [`比不了（${error.message}）：结构和脚本认识的不一样，说不清是不是放宽`];
      }
    }
    if (items.length > 0) found.push({ file, items, ...(note ? { note } : {}) });
  };
  for (const file of [...new Set(files)].sort()) {
    compare(file, (before, after) => RULES[file]
      ? RULES[file](JSON.parse(before), JSON.parse(after), moved)
      : [`${SELF} 的 RULES 里没有登记这份数据怎么算放宽，先补上`]);
  }
  for (const [file, names] of Object.entries(EXCEPTION_LISTS)) compare(file, (before, after) => exceptionLists(names, before, after, moved), moved(file));
  compare("package.json", (before, after) => checkScript(JSON.parse(before), JSON.parse(after)));

  if (readBase(BASE_CHECKS) !== null) {
    const was = shellSteps(readBase);
    const dropped = droppedSteps([...was.keys()], [...shellSteps(readHead).keys()]);
    // 按原来写着这一行的文件分开报。
    for (const file of [...new Set(was.values())].sort()) {
      const items = [...dropped].filter(([step]) => was.get(step) === file).map(([, item]) => item);
      if (items.length > 0) found.push({ file, items });
    }
  }

  // perf-allow 注释按文件数，文件改了名就和旧路径上的比。
  const allowed = (source) => source === null ? 0 : source.split("\n").filter((line) => ALLOW_COMMENT.test(line)).length;
  const paths = [...new Set(sources)].sort();
  const counted = new Map();
  for (const file of paths) counted.set(moved(file), (counted.get(moved(file)) ?? 0) + allowed(readBase(file)));
  for (const file of paths) {
    const [was, now] = [counted.get(file) ?? 0, allowed(readHead(file))];
    if (now > was) found.push({ file, items: [`perf-allow 注释${was === 0 ? `新增 ${now}` : ` ${was} → ${now}`} 处（带这个注释的行和它的下一行，检查不计数）`] });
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
  // 目标分支上有的文件读不出来就让它抛错：当成「没有」的话，放宽会被看成新增而漏过去。
  const atBase = new Set(git(root, ["ls-tree", "-r", "--name-only", "-z", base]).split("\0"));
  const readBase = (file) => atBase.has(file) ? git(root, ["show", `${base}:${file}`]) : null;
  const readHead = (file) => { try { return readFileSync(join(root, file), "utf8"); } catch { return null; } };
  const files = [...atBase, ...readdirSync(join(root, "scripts")).map((name) => `scripts/${name}`)].filter((file) => GUARD_DATA.test(file));
  const renames = new Map();
  const fields = git(root, ["diff", "--name-status", "-z", "-M", "--diff-filter=R", base, "--"]).split("\0");
  for (let at = 0; at + 2 < fields.length; at += 3) renames.set(fields[at + 1], fields[at + 2]);
  // perf-allow 只看这次改动碰过它的源码：改动的行里有它的文件，加上还没加进 git 的新文件。
  const touched = git(root, ["diff", "--name-only", "-z", "-M", "-Gperf-allow:", base, "--", "packages", "apps"]).split("\0");
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "packages", "apps"]).split("\0");
  const origins = new Map([...renames].map(([from, to]) => [to, from]));
  const sources = [...touched, ...untracked].filter((file) => ALLOW_SOURCES.test(file)).flatMap((file) => origins.has(file) ? [origins.get(file), file] : [file]);
  return { files, sources, readBase, readHead, moved: (file) => renames.get(file) ?? file };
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
    print("这些都只能收紧。先想办法不放宽；确实要放宽，先得到用户同意，在 PR 说明里写明放宽了什么、为什么，");
    print(`再由维护者给 PR 加上「${APPROVAL_LABEL}」标签（已经有这个标签就去掉再加一次：放行只对加标签时的那个提交有效）。`);
    print(`CI 用目标分支上的 ${SELF} 判断，改这个脚本不会让本 PR 通过。`);
  }
  if (process.env.GITHUB_ACTIONS === "true") annotate(found, approved);
  process.exit(approved ? 0 : 1);
}
