// 目录布局的检查（docs/design-docs/core-directory-layout.md）：路径只能经 `@actspace/shared` 的 `homePath` /
// `desktopPath` 得到，源码里不能再出现旧名字或手写的主目录子路径。三条规则，失败时打印 `文件:行号`：
//   1. 旧名字（旧子目录名、旧环境变量、旧解析函数）。
//   2. 在 `apps/desktop/src/main/index.ts`、`app-paths.ts` 之外调用 `getPath("userData")`。
//   3. 同一个 `join(` / `resolve(` 调用里既有 `dataRoot`，又有 `HOME_LAYOUT` 某个值的字符串字面量。测试文件不查这条。
// 扫描根可用 ACTSPACE_HOME_LAYOUT_ROOT 指定（测试用）；`HOME_LAYOUT` 的值永远从本仓库的 home-layout.ts 读，不跟着扫描根走。
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const scanRoot = process.env.ACTSPACE_HOME_LAYOUT_ROOT ? resolve(process.env.ACTSPACE_HOME_LAYOUT_ROOT) : repoRoot;

/** 扫描范围：`apps/*` 的 src、scripts，`packages/*` 下每个包的 src，加上根 `scripts/`。 */
const SCAN_PATTERNS = [
  ["apps", "*", "src"],
  ["apps", "*", "scripts"],
  ["packages", "*", "*", "src"],
  ["scripts"],
];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "dist-electron"]);
const SCANNED_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".sh", ".py", ".json", ".jsonl"]);

/**
 * 整个文件不查：定义布局的模块和它的测试（里面要写旧环境变量名来断言"设了就报错"），检查脚本自己和它的测试（样例里写着旧名字）。
 * 其他测试要断言旧环境变量会报错时，用 `["ACTSPACE", "DATA", "DIR"].join("_")` 这样的写法拼出名字，不要加进这里。
 */
const EXEMPT_FILES = new Set([
  "packages/util/shared/src/home-layout.ts",
  "packages/util/shared/src/test/home-layout.test.ts",
  "scripts/check-home-layout.mjs",
  "scripts/test/home-layout-check.test.mjs",
]);

/**
 * 录制的真实会话数据：里面的旧路径是当时写下的文本，改了会改变 token 估算，让等价测试失败
 * （计划决策记录，包 B）。只豁免这两个目录，且只对规则 1。
 */
const RECORDED_DATA_DIRECTORIES = [
  "apps/desktop/src/main/test/fixtures/surface-derived/",
  "apps/desktop/src/main/test/fixtures/context-trusted/",
];

/** 规则 2 允许读 Electron `userData` 的两个文件：目录布局在这里一次定好，其余代码拿到的是算好的路径。 */
const USER_DATA_FILES = new Set(["apps/desktop/src/main/index.ts", "apps/desktop/src/main/app-paths.ts"]);

const OLD_NAMES = [
  "sessions-v2",
  "artifacts-v2",
  "harness-state",
  "harness-artifacts",
  "ACTSPACE_DATA_DIR",
  "ACTSPACE_HARNESS_HOME",
  "resolveActSpaceDataRoot",
  "resolveActSpaceHarnessHome",
  "actspace-userData",
];
const OLD_NAME_PATTERN = new RegExp(OLD_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"), "gu");
const USER_DATA_PATTERN = /\bgetPath\(\s*(["'`])userData\1\s*\)/gu;
const PATH_CALL_PATTERN = /\b(?:join|resolve)\(/gu;

/** `HOME_LAYOUT` 的值，从 home-layout.ts 的源码里读，布局改了这里自动跟着变。 */
export async function readHomeLayoutValues(layoutSource) {
  const source = layoutSource ?? await readFile(join(repoRoot, "packages/util/shared/src/home-layout.ts"), "utf8");
  const block = /export const HOME_LAYOUT = Object\.freeze\(\{([\s\S]*?)\}\)/u.exec(source);
  if (!block) throw new Error("check-home-layout: cannot find HOME_LAYOUT in home-layout.ts");
  const values = [...block[1].matchAll(/^\s*\w+:\s*"([^"]+)"/gmu)].map((match) => match[1]);
  if (values.length === 0) throw new Error("check-home-layout: HOME_LAYOUT has no entries");
  return new Set(values);
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** 规则 3：每个 `join(`/`resolve(` 调用里，括号配平后看参数。返回出问题的行号（调用起点所在行）。 */
export function findLayoutLiteralsInPathCalls(text, layoutValues) {
  const hits = [];
  for (const match of text.matchAll(PATH_CALL_PATTERN)) {
    // 注释里写的 `join(dataRoot, ...)` 只是说明文字：整行是注释，或调用前已经有 `//`。
    const lineStart = text.lastIndexOf("\n", match.index) + 1;
    if (/^\s*(?:\/\/|\*|\/\*)|\/\//u.test(text.slice(lineStart, match.index))) continue;
    const open = match.index + match[0].length - 1;
    const call = readCall(text, open);
    if (call === undefined) continue;
    const mentionsDataRoot = call.identifiers.some((name) => name === "dataRoot");
    if (mentionsDataRoot && call.strings.some((value) => layoutValues.has(value))) hits.push(lineOf(text, match.index));
  }
  return hits;
}

/** 从 `(` 起读到配平的 `)`，收集其间字符串字面量的内容和字符串之外的标识符。 */
function readCall(text, open) {
  const strings = [];
  const identifiers = [];
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = readString(text, i);
      if (end === undefined) return undefined;
      strings.push(text.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    if (char === "/" && text[i + 1] === "/") { i = text.indexOf("\n", i); if (i < 0) return undefined; continue; }
    if (char === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i + 2); if (i < 0) return undefined; i += 2; continue; }
    if (char === "(") depth += 1;
    else if (char === ")") { depth -= 1; if (depth === 0) return { strings, identifiers }; }
    else if (/[A-Za-z_$]/u.test(char)) {
      let end = i + 1;
      while (end < text.length && /[\w$]/u.test(text[end])) end += 1;
      const name = text.slice(i, end);
      // 别的函数的参数（例如已经在用的 `homePath(dataRoot, "skills")`）不算这个 join/resolve 自己的参数。
      if (text[end] === "(" && name !== "join" && name !== "resolve") {
        const skipped = skipGroup(text, end);
        if (skipped === undefined) return undefined;
        i = skipped;
        continue;
      }
      identifiers.push(name);
      i = end;
      continue;
    }
    i += 1;
  }
  return undefined;
}

/** 从 `(` 起跳到配平的 `)` 之后；字符串里的括号不算。 */
function skipGroup(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = readString(text, i);
      if (end === undefined) return undefined;
      i = end;
    } else if (char === "(") depth += 1;
    else if (char === ")") { depth -= 1; if (depth === 0) return i + 1; }
  }
  return undefined;
}

/** 返回字符串结束引号的位置；模板字符串里的 `${}` 当作字符串内容，不拆开。 */
function readString(text, start) {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") { i += 1; continue; }
    if (text[i] === quote) return i;
    if (quote !== "`" && text[i] === "\n") return undefined;
  }
  return undefined;
}

function matchLines(text, pattern) {
  const hits = [];
  pattern.lastIndex = 0;
  for (const match of text.matchAll(pattern)) hits.push({ line: lineOf(text, match.index), match: match[0] });
  return hits;
}

const isTestFile = (path) => (/(?:^|\/)(?:test|tests|__tests__)\//u.test(path) || /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path));

/** 检查一个文件，返回 `文件:行号 说明` 的数组。`path` 是相对扫描根的 `/` 路径。 */
export function checkFile(path, text, layoutValues) {
  if (EXEMPT_FILES.has(path)) return [];
  const failures = [];
  if (!RECORDED_DATA_DIRECTORIES.some((directory) => path.startsWith(directory))) {
    for (const { line, match } of matchLines(text, OLD_NAME_PATTERN)) failures.push(`${path}:${line} 旧名字 ${match}（规则 1）`);
  }
  if (!USER_DATA_FILES.has(path)) {
    for (const { line } of matchLines(text, USER_DATA_PATTERN)) failures.push(`${path}:${line} 在 index.ts、app-paths.ts 之外读取 getPath("userData")（规则 2）`);
  }
  if (!isTestFile(path)) {
    for (const line of findLayoutLiteralsInPathCalls(text, layoutValues)) failures.push(`${path}:${line} join/resolve 里手写了 dataRoot 加布局子路径，改用 homePath（规则 3）`);
  }
  return failures;
}

async function listDirectories(root, patterns) {
  const found = [];
  async function expand(base, segments) {
    if (segments.length === 0) { found.push(base); return; }
    const [head, ...rest] = segments;
    if (head !== "*") { await expand(join(base, head), rest); return; }
    let entries;
    try { entries = await readdir(base, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) await expand(join(base, entry.name), rest);
  }
  for (const pattern of patterns) await expand(root, pattern);
  return found;
}

async function listFiles(directory) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const entry of entries) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path));
    else if (entry.isFile() && SCANNED_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf(".")))) files.push(path);
  }
  return files;
}

export async function runCheck(root = scanRoot) {
  const layoutValues = await readHomeLayoutValues();
  const files = new Set();
  for (const directory of await listDirectories(root, SCAN_PATTERNS)) for (const file of await listFiles(directory)) files.add(file);
  const failures = [];
  for (const file of [...files].sort()) {
    const path = relative(root, file).split(sep).join("/");
    failures.push(...checkFile(path, await readFile(file, "utf8"), layoutValues));
  }
  return { failures, scanned: files.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failures, scanned } = await runCheck();
  if (failures.length > 0) {
    console.error(`check:home-layout 失败（${failures.length} 处）。路径一律用 @actspace/shared 的 homePath / desktopPath，布局见 docs/design-docs/core-directory-layout.md。`);
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
  console.log(`check:home-layout 通过（扫描 ${scanned} 个文件）`);
}
