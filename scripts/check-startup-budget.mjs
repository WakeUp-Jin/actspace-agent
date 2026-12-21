#!/usr/bin/env node
// 启动预算（`pnpm check:startup-budget`）：启动时要加载的代码不能悄悄变多。
// 量的都是和机器无关的数（个数、字节），不量毫秒；耗时和内存只打印出来参考。
//   host      像桌面端那样把 Host 真的启动一次（apps/cli/dist/cli.js host serve --desktop，全新的数据目录，假模型），
//             记下它报告就绪之前加载的每个模块文件：模块个数、自己代码的字节数、第三方代码的字节数、第三方包的名单。
//   renderer  把渲染端构建到临时目录，读 index.html：首屏要加载的 JS、CSS 字节数（入口脚本和它静态依赖的 chunk），
//             应该按需加载的页面是不是还在首屏之外，只该有一份的库是不是被打进了两份。
//   web       同样的办法量 Web / PWA（apps/web）的首屏 JS、CSS。
//   desktop-main  把桌面端真的启动一次（Electron 从 apps/desktop 启动，全新的数据目录），主进程报告「输入框能用了」时
//             带上它加载过的每个脚本文件，汇总的方式和 host 一样。
// 预算记在 scripts/startup-budget.json，上限比写入时的数多留 5%（两个前端的首屏 JS 只留了 3%）。超出就失败，修法按顺序：
//   1. 先查是什么变大了。前端常见的三种：同一个库装了两个版本、两份都进了包；只该懒加载的代码被首屏静态 import；
//      包的根入口把生成的数据带了进来。查法见 docs/learnings/2026-10/20261006-dev-only-code-out-of-bundle.md 第 4、5 节；
//   2. 启动时用不到的代码改成用到时再 `await import()`（渲染端的整页组件放进 lazy-pages.tsx）；
//   3. 确实必须在启动时加载，手改预算文件（加包名、调上限），并在 PR 说明里写明多出来的是什么。放宽预算要用户同意。
// 用法：
//   node scripts/check-startup-budget.mjs [--host] [--renderer] [--web]   不写就这三部分都查
//   node scripts/check-startup-budget.mjs --desktop-main   要先 pnpm --filter @actspace/desktop build，还要能打开窗口：
//                 Linux 上没有显示环境时前面加 xvfb-run -a。不写参数时不查这一部分
//   加 --list     Host 和桌面主进程按包列出模块数和字节数，前端列出首屏的每个文件，找是谁变大了
//   加 --tighten  把预算收紧到当前的数加 5%（只会变小，已经更紧的不动；做完优化之后用）
// 每一部分都要先 pnpm build:deps。预算只在 Linux 上比对（CI 跑的平台）：别的平台上换行符不同，字节数不一样。
// 同一份检查也在测试里：前三部分在 scripts/test/startup-budget.test.mjs，随 pnpm test:scripts 跑；
// desktop-main 在 scripts/test/platform.test.mjs，设了 ACTSPACE_TEST_DESKTOP=1 才跑，CI 的「构建与原生验证」每个 PR 都跑。
import { exec, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { packageOf, readWorkspace } from "./test-scope.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUDGET_PATH = join(repoRoot, "scripts", "startup-budget.json");
/** 上限比当前值多留的余量。日常改动会让数字小幅波动，留太少每个 PR 都要改预算，留太多守不住。 */
const HEADROOM = 1.05;

const size = (bytes) => bytes < 10_240 ? `${bytes} 字节` : `${Math.round(bytes / 1024)} KB`;
const withHeadroom = (value) => Math.ceil(value * HEADROOM);

/**
 * 模块文件属于谁：node_modules 里的算第三方包，其余算自己的代码。
 * 安装包里工作区的包也放在 node_modules 下面，按包名认，仍算自己的代码。
 * 自己的代码里，不在工作区任何一个包里的，是 Host 启动时在数据目录里生成的 Harness 制品。
 */
export function moduleOwner(path, { root = repoRoot, workspace }) {
  const normalized = path.replaceAll("\\", "/");
  const at = normalized.lastIndexOf("/node_modules/");
  if (at !== -1) {
    const [scope, rest] = normalized.slice(at + "/node_modules/".length).split("/");
    const name = scope.startsWith("@") ? `${scope}/${rest}` : scope;
    return { external: !workspace.some((pkg) => pkg.name === name), name };
  }
  return { external: false, name: packageOf(relative(root, path).replaceAll("\\", "/"), workspace)?.name ?? "数据目录里的 Harness 制品" };
}

/** 把每个模块的字节数和归属汇总成要和预算比的数。 */
export function summarizeModules(modules) {
  const packages = new Map();
  const summary = { modules: modules.length, ownBytes: 0, externalBytes: 0 };
  for (const { owner, bytes } of modules) {
    summary[owner.external ? "externalBytes" : "ownBytes"] += bytes;
    const key = `${owner.external}:${owner.name}`;
    const entry = packages.get(key) ?? { name: owner.name, external: owner.external, modules: 0, bytes: 0 };
    entry.modules += 1;
    entry.bytes += bytes;
    packages.set(key, entry);
  }
  const all = [...packages.values()].sort((a, b) => b.bytes - a.bytes);
  return { ...summary, packages: all, externalPackages: all.filter((entry) => entry.external).map((entry) => entry.name).sort() };
}

/** 真的启动一次 Host，返回它就绪之前加载的模块的汇总，外加这台机器上的耗时和内存。 */
export async function measureHost({ root = repoRoot, cli = join(root, "apps", "cli", "dist", "cli.js") } = {}) {
  if (!existsSync(cli)) throw new Error(`找不到 ${relative(root, cli)}，先跑 pnpm build:deps`);
  const workspace = readWorkspace(root);
  const temp = await realpath(await mkdtemp(join(tmpdir(), "actspace-startup-budget-")));
  const home = join(temp, "data");
  const trace = join(temp, "trace.json");
  const env = { ...process.env, HOME: temp, USERPROFILE: temp, ACTSPACE_HOME: home, ACTSPACE_DESKTOP_DATA_DIR: join(temp, "app"), ACTSPACE_STARTUP_TRACE: trace };
  const started = performance.now();
  // 和 apps/desktop/src/main/service.ts 启动服务的方式一样，多一个 --mock：不连真实模型，加载的模块和不带时相同。
  const child = fork(cli, ["host", "serve", "--desktop", "--replace", "--mock", "--config", join(home, "host.json")], {
    env, silent: true, execArgv: ["--import", pathToFileURL(join(repoRoot, "scripts", "startup-trace-hook.mjs")).href],
  });
  let logs = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (bytes) => { logs += bytes; });
  const exited = once(child, "exit");
  try {
    const message = once(child, "message").then(([value]) => value);
    child.send({ kind: "start", token: "startup-budget-".padEnd(48, "x") });
    const ready = await Promise.race([message, exited.then(() => { throw new Error(`Host 在就绪前退出了：\n${logs}`); })]);
    if (ready.kind !== "listening") throw new Error(`Host 没有启动成功：${JSON.stringify(ready)}\n${logs}`);
    const milliseconds = Math.round(performance.now() - started);
    const traced = JSON.parse(readFileSync(trace, "utf8"));
    // 数据目录在下面就删掉了，字节数要现在取。
    const modules = traced.modules.map((url) => {
      const path = fileURLToPath(url);
      return { bytes: statSync(path).size, owner: moduleOwner(path, { root, workspace }) };
    });
    return { ...summarizeModules(modules), milliseconds, rss: traced.rss };
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/** 量启动时加载了哪些模块的两个进程：提示里怎么称呼（英文名后面带一个空格，和中文隔开），预算文件里是哪一节。 */
export const PROCESSES = {
  host: { label: "Host ", section: "host" },
  desktopMain: { label: "桌面主进程", section: "desktopMain" },
};

/**
 * 真的启动一次桌面端，返回主进程报告「输入框能用了」之前加载的脚本文件的汇总，外加这台机器上的耗时。
 * `ACTSPACE_VERIFY_DESKTOP=1` 让主进程报告这一次之后自己退出，报告里带着它加载过的脚本文件（apps/desktop/src/main/verify-desktop.ts）。
 * 不给参数就从源码启动，用一个临时的数据目录。量安装包时给 `app`（安装包里的 resources/app）和 `command`（安装包的可执行文件）。
 * `env` 是启动它用的环境变量，要带 HOME、ACTSPACE_HOME（已经建好的目录）和 ACTSPACE_DESKTOP_DATA_DIR，`cwd` 是它的工作目录。
 */
export async function measureDesktopMain({ root = repoRoot, app = join(root, "apps", "desktop"), command, env, cwd } = {}) {
  for (const built of ["dist-electron/main/index.js", "dist/index.html"]) {
    if (!existsSync(join(app, built))) throw new Error(`找不到 ${join(app, built)}，先跑 pnpm --filter @actspace/desktop build`);
  }
  const workspace = readWorkspace(root);
  const temp = env ? undefined : await realpath(await mkdtemp(join(tmpdir(), "actspace-startup-budget-")));
  if (temp) {
    // 换了 HOME 之后 X 找不到原来的授权文件，先把它的位置记下来。
    env = { XAUTHORITY: join(homedir(), ".Xauthority"), ...process.env, HOME: temp, USERPROFILE: temp, ACTSPACE_HOME: join(temp, "data"), ACTSPACE_DESKTOP_DATA_DIR: join(temp, "app") };
    // 这几个变量会让 Electron 换一种方式启动，或者去加载开发服务器上的页面。
    for (const name of ["NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE", "VITE_DEV_SERVER_URL", "ACTSPACE_DEV_APP_ID"]) delete env[name];
    await mkdir(env.ACTSPACE_HOME);
  }
  // electron 这个包导出的是可执行文件的路径。从源码启动时把应用目录传给它，安装包的可执行文件自己知道应用在哪。
  const [executable, args] = command ? [command, []] : [createRequire(join(app, "package.json"))("electron"), [app]];
  const started = performance.now();
  const child = spawn(executable, args, { cwd: cwd ?? temp, env: { ...env, ACTSPACE_VERIFY_DESKTOP: "1" }, stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 120_000 });
  let logs = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { logs += text; });
  const exited = once(child, "close");
  try {
    const [ready] = await Promise.race([once(child, "message"), exited.then(([code, signal]) => {
      throw new Error(`桌面端没有报告就绪就退出了（${signal ?? `退出码 ${code}`}）。Linux 上没有显示环境时，命令前面加 xvfb-run -a。它的输出：\n${logs.slice(-4000)}`);
    })]);
    if (ready?.kind !== "desktop-ready" || !Array.isArray(ready.modules)) throw new Error(`桌面端的就绪报告里没有加载过的脚本文件：${JSON.stringify(ready).slice(0, 400)}`);
    const milliseconds = Math.round(performance.now() - started);
    const own = { external: false, name: JSON.parse(readFileSync(join(app, "package.json"), "utf8")).name };
    const inApp = `${await realpath(app)}${sep}`;
    // 从源码启动时，列表里多一个 Electron 自带的启动器（default_app.asar 里的 main.js），它不是产品的代码。
    const modules = [...new Set(ready.modules)].filter((url) => !url.includes(".asar/")).map((url) => {
      const path = fileURLToPath(url);
      // 安装包里主进程自己的代码不在工作区的目录里，按应用目录认。
      const owner = path.startsWith(inApp) && !path.includes(`${sep}node_modules${sep}`) ? own : moduleOwner(path, { root, workspace });
      return { bytes: statSync(path).size, owner };
    });
    // 报告之后它自己退出，连同它启动的 Host。等它退完再删数据目录。
    await exited;
    return { ...summarizeModules(modules), milliseconds };
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/** 一个进程和预算比较 → { problems: 超出预算（失败）, notices: 明显低于预算（可以收紧） }。`budget` 是预算文件里这个进程的那一节，没有这一节算失败。 */
export function compareProcess(measured, budget, { label, section }) {
  if (!budget) return { problems: [`${label}没有登记预算：在 scripts/startup-budget.json 里补上 ${section} 一节`], notices: [] };
  const problems = [];
  const notices = [];
  const external = new Map(measured.packages.filter((entry) => entry.external).map((entry) => [entry.name, entry]));
  for (const name of measured.externalPackages) {
    if (budget.externalPackages.includes(name)) continue;
    const { modules, bytes } = external.get(name);
    problems.push(`${label}启动时多加载了第三方包 ${name}（${modules} 个模块，${size(bytes)}）。启动时用不到就改成用到时再 import；确实要在启动时加载，把它加进预算的 ${section}.externalPackages`);
  }
  for (const name of budget.externalPackages) {
    if (!measured.externalPackages.includes(name)) notices.push(`${label}的启动路径上已经没有第三方包 ${name}`);
  }
  const limits = [["modules", "启动时加载的模块数", String], ["ownBytes", "启动时加载的自己的代码", size], ["externalBytes", "启动时加载的第三方代码", size]];
  for (const [key, what, format] of limits) {
    if (measured[key] > budget[key]) problems.push(`${label}${what}是 ${format(measured[key])}，比预算 ${format(budget[key])} 多了 ${format(measured[key] - budget[key])}。用 --list 看各个包占了多少`);
    else if (withHeadroom(measured[key]) < budget[key]) notices.push(`${label}${what}降到了 ${format(measured[key])}（预算 ${format(budget[key])}）`);
  }
  return { problems, notices };
}

/** 两个前端：在哪个目录构建、提示里怎么称呼、首屏超了之后怎么修。 */
export const FRONTENDS = {
  renderer: { app: "apps/desktop", label: "渲染端", fix: "首屏用不到的页面和大依赖放到 lazy-pages.tsx 或用到时再 import" },
  web: { app: "apps/web", label: "Web 端", fix: "首屏用不到的页面和大依赖改成用到时再 import" },
};

/** 标签里一个属性的值，单引号双引号都认；`data-href` 这样带前缀的不算 `href`。 */
function attribute(tag, name) {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return match ? (match[1] ?? match[2]) : undefined;
}

/**
 * 一个 chunk 开头的静态 import 引用的地址。只读开头：Rollup 把静态 import 排在 chunk 最前面，Vite 至多在它们前面加一行
 * `__vite__mapDeps`；往后找会把代码里长得像 import 的字符串也算进来。
 */
export function staticImports(code) {
  const statement = /import\s*(?:[^"'();]*?\bfrom\s*)?["']([^"']+)["'];?\s*/y;
  statement.lastIndex = /^const __vite__mapDeps=[^\n]*\n/.exec(code)?.[0].length ?? 0;
  const targets = [];
  for (let match = statement.exec(code); match; match = statement.exec(code)) targets.push(match[1]);
  return targets;
}

/**
 * 从构建好的前端算首屏要加载的文件：index.html 里的入口脚本和样式表，加上入口静态依赖的 chunk。
 * 静态依赖的 chunk 从两处认：Vite 写进 index.html 的 modulepreload，和每个文件开头的 import 语句。
 * 两处平时是同一批文件；关掉 Vite 的 `build.modulePreload` 之后只剩后一处，所以两处都看。动态 `import()` 的不算。
 * `files` 是构建产物里的全部文件（相对产物目录的 POSIX 路径）到字节数的表，`read(name)` 返回一个文件的内容。
 */
export function measureRenderer(html, files, read = () => "") {
  const initial = { js: [], css: [] };
  const add = (list, file) => { if (!list.includes(file)) list.push(file); };
  for (const tag of html.match(/<(?:script|link)\b[^>]*>/gi) ?? []) {
    const script = /^<script\b/i.test(tag);
    const rel = script ? null : attribute(tag, "rel")?.toLowerCase();
    const target = attribute(tag, script ? "src" : "href");
    if (!target || (!script && rel !== "modulepreload" && rel !== "stylesheet")) continue;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) {
      if (rel === "stylesheet") continue;
      throw new Error(`index.html 引用了不在构建产物里的脚本 ${target}，首屏的 JS 量不全`);
    }
    // Vite 的地址有两种：桌面端相对 index.html（./assets/…），Web 从站点根算起（/assets/…），站点根就是 index.html 所在目录。
    add(rel === "stylesheet" ? initial.css : initial.js, target.replace(/^\.?\//, ""));
  }
  if (initial.js.length === 0) throw new Error("index.html 里没有入口脚本，构建产物不对");
  const sizeOf = (name) => {
    if (!files.has(name)) throw new Error(`首屏要加载的 ${name} 不在构建产物里`);
    return files.get(name);
  };
  let initialJsBytes = 0;
  // initial.js 边走边长：每个文件静态 import 的 chunk 接在后面，直到没有新的。
  for (const file of initial.js) {
    initialJsBytes += sizeOf(file);
    for (const target of staticImports(read(file))) {
      if (target.startsWith(".")) add(initial.js, posix.join(posix.dirname(file), target));
    }
  }
  return { initialJs: initial.js, initialJsBytes, initialCssBytes: initial.css.reduce((sum, name) => sum + sizeOf(name), 0), chunks: [...files.keys()].filter((name) => name.endsWith(".js")) };
}

/**
 * 把一个前端构建到临时目录再量，不依赖它的 dist 是不是最新的。
 * `singleCopy` 是「库名 → 这个库自己的一段文字」：在全部 JS 里数这段文字出现几次，结果放在 `copies` 里。
 * 返回的 `files` 是产物里每个文件的字节数。
 */
export async function measureRendererBuild({ root = repoRoot, app = FRONTENDS.renderer.app, singleCopy = {} } = {}) {
  const out = await mkdtemp(join(tmpdir(), "actspace-renderer-budget-"));
  try {
    await promisify(exec)(`pnpm exec vite build --outDir "${out}" --emptyOutDir --logLevel error`, { cwd: join(root, app), maxBuffer: 16 * 1024 * 1024 })
      .catch((error) => { throw new Error(`${app} 构建失败：\n${error.stdout ?? ""}${error.stderr ?? error.message}`); });
    const files = new Map(readdirSync(out, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile())
      .map((entry) => [relative(out, join(entry.parentPath, entry.name)).replaceAll("\\", "/"), statSync(join(entry.parentPath, entry.name)).size]));
    const read = (name) => readFileSync(join(out, name), "utf8");
    const measured = measureRenderer(read("index.html"), files, read);
    const copies = Object.fromEntries(Object.keys(singleCopy).map((name) => [name, 0]));
    if (Object.keys(singleCopy).length > 0) {
      for (const chunk of measured.chunks) {
        const code = read(chunk);
        for (const [name, marker] of Object.entries(singleCopy)) copies[name] += code.split(marker).length - 1;
      }
    }
    return { ...measured, copies, files };
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/** `assets/SettingsPage-Dx3k9_aB.js` 这样的 chunk 文件名里，哈希前面的名字。 */
function chunkName(file) {
  return /^assets\/(.+)-[\w-]{8}\.js$/.exec(file)?.[1] ?? null;
}

/** `frontend` 是 FRONTENDS 里的一项；`budget` 是预算文件里它的那一节，没有这一节算失败。 */
export function compareRenderer(measured, budget, frontend = FRONTENDS.renderer) {
  const { label, fix } = frontend;
  if (!budget) return { problems: [`${label}没有登记预算：在 scripts/startup-budget.json 里补上它的一节`], notices: [] };
  const problems = [];
  const notices = [];
  for (const [key, what] of [["initialJsBytes", "首屏 JS"], ["initialCssBytes", "首屏 CSS"]]) {
    if (!Number.isFinite(budget[key])) problems.push(`${label}${what} 是 ${size(measured[key])}，预算里没有登记 ${key}`);
    else if (measured[key] > budget[key]) problems.push(`${label}${what} 是 ${size(measured[key])}，比预算 ${size(budget[key])} 多了 ${size(measured[key] - budget[key])}。${fix}`);
    else if (withHeadroom(measured[key]) < budget[key]) notices.push(`${label}${what} 降到了 ${size(measured[key])}（预算 ${size(budget[key])}）`);
  }
  const initial = new Set(measured.initialJs.map(chunkName));
  const built = new Set(measured.chunks.map(chunkName));
  for (const name of budget.lazyChunks ?? []) {
    if (initial.has(name)) problems.push(`${label} ${name} 应该按需加载，现在进了首屏`);
    else if (!built.has(name)) problems.push(`${label} ${name} 不再是独立的 chunk：它被静态 import 并进了别的 chunk（多半是首屏）。恢复成只动态加载；确实不该再懒加载，从预算的 lazyChunks 里去掉`);
  }
  for (const [name, marker] of Object.entries(budget.singleCopy ?? {})) {
    const copies = measured.copies?.[name] ?? 0;
    if (copies > 1) problems.push(`${label}的构建产物里 ${name} 有 ${copies} 份（数的是它自己的文字「${marker}」）。多半是装了两个版本、两份都进了包：用 pnpm why ${name} 看是谁带进来的，在 ${frontend.app}/vite.config.mts 的 resolve.dedupe 里写上它`);
    else if (copies === 0) problems.push(`${label}的构建产物里找不到 ${name} 的文字「${marker}」，没法确认它只有一份。库升级后文字变了，就在预算的 singleCopy 里换一段它现在有的；它确实不再打进产物，就把这一项去掉`);
  }
  return { problems, notices };
}

function tightened(measured, budget, keys) {
  return Object.fromEntries(keys.map((key) => [key, Math.min(budget[key], withHeadroom(measured[key]))]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const flags = new Set(process.argv.slice(2));
  const all = !["--host", "--renderer", "--web", "--desktop-main"].some((flag) => flags.has(flag));
  const budget = JSON.parse(readFileSync(BUDGET_PATH, "utf8"));
  const compared = process.platform === "linux";
  const problems = [];
  const notices = [];
  const collect = (result) => { problems.push(...result.problems); notices.push(...result.notices); };
  const processes = [
    { ...PROCESSES.host, wanted: all || flags.has("--host"), measure: measureHost },
    { ...PROCESSES.desktopMain, wanted: flags.has("--desktop-main"), measure: measureDesktopMain },
  ];
  try {
    for (const { wanted, measure, ...target } of processes) {
      if (!wanted) continue;
      const measured = await measure();
      const reference = measured.rss ? `这台机器上用了 ${measured.milliseconds} ms，常驻内存 ${Math.round(measured.rss / 1024 / 1024)} MB，这两个数只供参考` : `这台机器上用了 ${measured.milliseconds} ms，只供参考`;
      console.log(`${target.label}启动：${measured.modules} 个模块，自己的代码 ${size(measured.ownBytes)}，第三方 ${size(measured.externalBytes)}（${measured.externalPackages.length} 个包）。${reference}`);
      if (flags.has("--list")) for (const entry of measured.packages) console.log(`  ${String(entry.modules).padStart(5)} 个模块 ${size(entry.bytes).padStart(9)}  ${entry.name}${entry.external ? "" : "（自己的代码）"}`);
      if (compared) {
        const section = budget[target.section];
        collect(compareProcess(measured, section, target));
        // 没有这一节时上面已经记了一个问题，下面就退出了，不会写回。
        if (section) budget[target.section] = { ...tightened(measured, section, ["modules", "ownBytes", "externalBytes"]), externalPackages: section.externalPackages.filter((name) => measured.externalPackages.includes(name)) };
      }
    }
    for (const [key, frontend] of Object.entries(FRONTENDS)) {
      if (!all && !flags.has(`--${key}`)) continue;
      const measured = await measureRendererBuild({ app: frontend.app, singleCopy: budget[key]?.singleCopy });
      console.log(`${frontend.label}首屏：JS ${size(measured.initialJsBytes)}（${measured.initialJs.length} 个文件），CSS ${size(measured.initialCssBytes)}`);
      if (flags.has("--list")) for (const file of measured.initialJs) console.log(`  ${size(measured.files.get(file)).padStart(9)}  ${file}`);
      if (compared) {
        const result = compareRenderer(measured, budget[key], frontend);
        collect(result);
        // 有问题时下面就退出了，不会写回；没问题说明这一节在，而且两个上限都登记了。
        if (result.problems.length === 0) budget[key] = { ...budget[key], ...tightened(measured, budget[key], ["initialJsBytes", "initialCssBytes"]) };
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (!compared) console.log("预算只在 Linux 上比对，这里只量不比。");
  if (problems.length > 0) {
    console.error(`启动预算超了（${problems.length} 处）：`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  if (flags.has("--tighten") && compared) {
    writeFileSync(BUDGET_PATH, `${JSON.stringify(budget, null, 2)}\n`);
    console.log("已把预算收紧到当前的数，写入 scripts/startup-budget.json");
  } else if (notices.length > 0) {
    console.log("可以收紧预算（加 --tighten）：");
    for (const notice of notices) console.log(`- ${notice}`);
  }
  console.log("启动预算检查通过");
}
