#!/usr/bin/env node
// 生成 actspace-docs Skill 里两组"查表用"的参考文档，手写的部分不动：
//   references/api/      `@actspace/plugin-sdk` 的每个导出：种类、签名、说明、来自哪个包。一类能力一页，外加 index.md。
//                        从 SDK 的源码用 TypeScript 编译器读出来，不需要先构建。
//   references/plugins/  每个内置插件一页（<插件 id>.md）加 index.md：做什么、提供和依赖哪些服务、注册哪些工具、
//                        谁依赖它、改它何时生效。从构建好的 Host（packages/core/runtime/dist）的插件目录读，
//                        和 scripts/generate-plugin-loader.mjs 一样要先 `pnpm build:deps`，源码变了之后要重新构建。
// 生成物里没有时间戳，同样的输入得到同样的输出。`--check` 只比较，生成物过期（含多出来的旧文件）就失败。
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageTable, resolvePackageSource } from "./check-plugin-identity.mjs";
import { exitIfBuildMissing, missingBuildOutput, regenerateHint } from "./rebuild-hint.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ts = createRequire(new URL("../packages/util/shared/package.json", import.meta.url))("typescript");

export const DOCS_ROOT = "packages/skill/official-skills/skills/actspace-docs";
export const SDK_DIR = "packages/harness-evolution/plugin-sdk";
const RUNTIME_DIST = "packages/core/runtime/dist";
const GENERATED = "<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->";

/** SDK 的六类能力：一个源文件一页。`manifest` 写这类能力在插件清单里要配合声明的东西。 */
export const CAPABILITIES = [
  { file: "tool.ts", slug: "tools", title: "注册工具", when: "要写一个让模型调用的工具，或者查 `definePlugin`、`defineTool`、`registerTool` 的签名时。", manifest: "清单的 `injects` 写 `tools.runtime`，`contributions.tools` 列出工具名。" },
  { file: "tool-hooks.ts", slug: "tool-hooks", title: "工具钩子", when: "要在工具执行前后改参数、包住或替换工具体、修饰输出时。", manifest: "" },
  { file: "loop-hooks.ts", slug: "loop-hooks", title: "Loop 钩子", when: "要在 Agent 的一个 Step 前后、请求发出前、请求失败后、一轮结束前介入时。", manifest: "" },
  { file: "notifications.ts", slug: "notifications", title: "通知事件", when: "要观察 `tools/result`、`agent/status` 这类事件，或者发出自己的通知时。", manifest: "" },
  { file: "context-source.ts", slug: "context-source", title: "上下文来源", when: "要每次请求往模型的上下文里补一段文字时。", manifest: "清单的 `injects` 写 `context.assembly`，`contributions.services` 写 `context.source.<kind>`。" },
  { file: "services.ts", slug: "services", title: "服务", when: "要把自己的能力作为服务提供给别的插件，或者取别的插件提供的服务时。", manifest: "提供方在 `contributions.services` 声明服务 id；取用方在 `injects`（必需）或 `optionalInjects`（可选）里写这个 id。" },
];

const posix = (value) => value.split(path.sep).join("/");

// ---------------------------------------------------------------------------------------------------------------
// API 页：从 SDK 源码读导出

/** 一个 TypeScript 程序：根是 SDK 的源文件，`@actspace/*` 的导入按各包 exports 指向源码，不依赖构建产物。 */
function createSdkProgram(root) {
  const table = packageTable(root);
  const exists = (file) => fs.existsSync(path.join(root, file));
  const paths = {};
  for (const [name, entry] of table) {
    for (const subpath of Object.keys(entry.exports)) {
      const specifier = subpath === "." ? name : `${name}${subpath.slice(1)}`;
      const file = resolvePackageSource(specifier, table, exists);
      if (file) paths[specifier] = [file];
    }
  }
  const srcDir = path.join(root, SDK_DIR, "src");
  const rootNames = fs.readdirSync(srcDir).filter((name) => name.endsWith(".ts")).map((name) => path.join(srcDir, name));
  const program = ts.createProgram(rootNames, {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    baseUrl: root, paths, noEmit: true, skipLibCheck: true, types: [], strict: true,
  });
  return { program, checker: program.getTypeChecker(), table, srcDir };
}

function packageOfFile(table, root, file) {
  const rel = posix(path.relative(root, file));
  let best;
  for (const [name, entry] of table) if (rel.startsWith(`${entry.dir}/`) && (!best || entry.dir.length > best.dir.length)) best = { name, dir: entry.dir };
  return { rel, pkg: best?.name ?? "（未知包）" };
}

function kindOf(decl) {
  if (ts.isFunctionDeclaration(decl)) return "函数";
  if (ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl)) return "类型";
  if (ts.isVariableDeclaration(decl)) return "常量";
  if (ts.isClassDeclaration(decl)) return "类";
  if (ts.isEnumDeclaration(decl)) return "枚举";
  return undefined;
}

function signatureOf(decl, checker) {
  if (ts.isFunctionDeclaration(decl)) {
    const end = decl.body ? decl.body.getStart() : decl.getEnd();
    return decl.getSourceFile().text.slice(decl.getStart(), end).trim().replace(/^export\s+/, "").replace(/;$/, "");
  }
  if (ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl)) return decl.getText().replace(/^export\s+/, "");
  if (ts.isVariableDeclaration(decl)) return `const ${decl.name.getText()}: ${checker.typeToString(checker.getTypeAtLocation(decl))}`;
  if (ts.isClassDeclaration(decl)) return classSignature(decl);
  return decl.getText().replace(/^export\s+/, "");
}

/** 类只列对外的成员签名，不带方法体和私有成员。 */
function classSignature(decl) {
  const text = decl.getSourceFile().text;
  const heritage = text.slice(decl.getStart(), decl.members.pos - 1).trim().replace(/^export\s+/, "").replace(/\s*\{?$/, "");
  const members = decl.members
    .filter((member) => !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private) && !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Protected))
    .map((member) => {
      const body = member.body;
      const end = body ? body.getStart() : member.getEnd();
      return `  ${text.slice(member.getStart(), end).trim().replace(/;$/, "").replace(/^async\s+/, "").replace(/\bprivate\s+/g, "")};`;
    });
  return `${heritage} {\n${members.join("\n")}\n}`;
}

/** SDK 入口导出的全部名字，按能力分页：[{ capability, items: [{ name, kind, signature, doc, tags, pkg, file }] }]。 */
export function readSdkApi(root = repoRoot) {
  const { program, checker, table, srcDir } = createSdkProgram(root);
  const sourceOf = (file) => {
    const sf = program.getSourceFile(path.join(srcDir, file));
    if (!sf) throw new Error(`SDK 源文件缺失：${SDK_DIR}/src/${file}`);
    return sf;
  };
  const exportsOf = (file) => {
    const sf = sourceOf(file);
    const symbol = checker.getSymbolAtLocation(sf);
    return symbol ? checker.getExportsOfModule(symbol) : [];
  };
  const indexNames = new Set(exportsOf("index.ts").map((symbol) => symbol.getName()));
  const claimed = new Set();
  const pages = CAPABILITIES.map((capability) => {
    const items = [];
    for (const symbol of exportsOf(capability.file)) {
      const name = symbol.getName();
      if (claimed.has(name)) continue;
      claimed.add(name);
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const decl = target.declarations?.find((candidate) => kindOf(candidate));
      if (!decl) throw new Error(`${SDK_DIR}/src/${capability.file} 导出的 ${name} 找不到声明；它来自的包没有解析到源码。`);
      const { rel, pkg } = packageOfFile(table, root, decl.getSourceFile().fileName);
      items.push({
        name, kind: kindOf(decl), signature: signatureOf(decl, checker),
        doc: ts.displayPartsToString(target.getDocumentationComment(checker)).trim(),
        tags: target.getJsDocTags(checker).map((tag) => ({ name: tag.name, text: ts.displayPartsToString(tag.text ?? []).trim() })),
        pkg, file: rel,
      });
    }
    return { capability, items };
  });
  const missing = [...indexNames].filter((name) => !claimed.has(name));
  if (missing.length > 0) throw new Error(`${SDK_DIR}/src/index.ts 导出了 ${missing.join("、")}，但六个能力文件里都没有导出它们；把它们挪进对应的能力文件。`);
  return pages;
}

const KIND_ORDER = ["函数", "常量", "类", "枚举", "类型"];

function renderApiPage({ capability, items }) {
  const lines = [
    `# ${capability.title}（\`${capability.slug}\`）`, "",
    `什么时候读：${capability.when}`, "",
    GENERATED, "",
    `源文件：\`${SDK_DIR}/src/${capability.file}\`。从 \`@actspace/plugin-sdk\` 引入。`,
  ];
  if (capability.manifest) lines.push("", `配合的清单声明：${capability.manifest}`);
  for (const kind of KIND_ORDER) {
    const group = items.filter((item) => item.kind === kind);
    if (group.length === 0) continue;
    lines.push("", `## ${kind}`);
    for (const item of group) {
      lines.push("", `### \`${item.name}\``, "", `来自 \`${item.pkg}\`（\`${item.file}\`）。`);
      if (item.doc) lines.push("", item.doc);
      const tags = item.tags.filter((tag) => tag.text !== "" && tag.name !== "mode");
      if (tags.length > 0) lines.push("", ...tags.map((tag) => `- \`@${tag.name}\` ${tag.text}`));
      lines.push("", "```ts", item.signature, "```");
    }
  }
  return `${lines.join("\n")}\n`;
}

function renderApiIndex(pages) {
  const lines = [
    "# 插件 SDK 参考（`@actspace/plugin-sdk`）", "",
    "什么时候读：要查 SDK 里某个函数、类型的签名，或者想知道一个名字来自哪个包时。", "",
    GENERATED, "",
    "SDK 是自写插件取用 Host 能力的入口：`plugin.ts` 只从 `@actspace/plugin-sdk` 引入，不直接引内部包。它只转发 Host 已有的类型和服务。六类能力各一页：", "",
    "| 页 | 能力 | 导出 |", "| --- | --- | --- |",
    ...pages.map(({ capability, items }) => `| [\`${capability.slug}.md\`](${capability.slug}.md) | ${capability.title} | ${items.map((item) => `\`${item.name}\``).join("、")} |`),
  ];
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// 插件页：从 Host 构建里的插件目录读

/** 插件页要读的构建产物：插件目录，和编辑流程判定「改动何时生效」的两个函数。 */
const HOST_BUILD_OUTPUT = [`${RUNTIME_DIST}/plugin-catalog.js`, `${RUNTIME_DIST}/harness/plugin-edits-host.js`, "packages/harness-evolution/harness-repo/dist/index.js"];

async function loadHostModules(root) {
  const missing = missingBuildOutput(root, HOST_BUILD_OUTPUT);
  if (missing) throw new Error(missing);
  const [catalogFile, timingFile, repoFile] = HOST_BUILD_OUTPUT.map((file) => path.join(root, file));
  const catalog = (await import(pathToFileURL(catalogFile).href)).PLUGIN_CATALOG;
  const { effectiveTimingOf } = await import(pathToFileURL(timingFile).href);
  const { classifyEffective } = await import(pathToFileURL(repoFile).href);
  return { catalog, effectiveTimingOf, classifyEffective };
}

const TIMING_TEXT = { "next-step": "下一步生效（原地替换）", idle: "空闲后生效（没有对话在运行时原地替换）", restart: "重启应用后生效" };
const groupOf = (entry, timing) => entry.loaders.includes("host") && !entry.loaders.includes("harness") ? "Host" : timing.kernelEntries.has(entry.id) ? "内核" : "工具";

/** 在这个条目上做一次改动（换成自己的实现，或停用），何时生效：用的是编辑流程自己的判定函数。 */
function timingFor(entry, ctx) {
  const asEntry = (item) => ({ entryId: item.id, enabled: true, state: "active", provides: item.manifest.behaviors[0].provides, injects: item.manifest.behaviors[0].injects, optionalInjects: item.manifest.behaviors[0].optionalInjects ?? [] });
  const all = ctx.catalog.map(asEntry);
  const side = entry.loaders.includes("harness") ? "harness" : "host";
  const decision = ctx.classifyEffective([{ entryId: entry.id, side, change: "artifact" }], { before: all, after: all, ...ctx.timing });
  return decision.entries[0];
}

function packageOfModule(table, specifier) {
  const match = /^(@actspace\/[^/]+)/.exec(specifier);
  const entry = match && table.get(match[1]);
  return entry ? { name: match[1], dir: entry.dir } : { name: specifier, dir: undefined };
}

const list = (items, render = (item) => `\`${item}\``) => items.map((item) => `- ${render(item)}`);

function renderPluginPage(entry, ctx) {
  const behavior = entry.manifest.behaviors[0];
  const display = entry.manifest.display ?? {};
  const { name: pkg, dir } = packageOfModule(ctx.table, entry.module);
  const group = groupOf(entry, ctx.timing);
  const side = entry.loaders.join(" + ");
  const required = behavior.injects ?? [];
  const optional = behavior.optionalInjects ?? [];
  const provides = behavior.provides ?? [];
  const tools = entry.manifest.contributions.tools ?? [];
  const events = entry.manifest.contributions.events ?? [];
  const dependents = ctx.catalog
    .filter((other) => other.id !== entry.id)
    .map((other) => {
      const otherBehavior = other.manifest.behaviors[0];
      const needs = provides.filter((service) => (otherBehavior.injects ?? []).includes(service));
      const wants = provides.filter((service) => (otherBehavior.optionalInjects ?? []).includes(service));
      return { other, needs, wants };
    })
    .filter((item) => item.needs.length + item.wants.length > 0);
  const timing = timingFor(entry, ctx);
  const lines = [
    `# ${display.title ?? entry.id}（\`${entry.id}\`）`, "",
    "什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。", "",
    GENERATED, "",
    `${display.description ?? ""}`.trim(), "",
    "| 项 | 值 |", "| --- | --- |",
    `| 条目 id | \`${entry.id}\`（\`patch.yml\` 里 \`target\` 写这个） |`,
    `| 分组 | ${group} |`,
    `| 装载位置 | ${side} |`,
    `| 插件 id | \`${entry.manifest.pluginId}\` |`,
    `| 版本 | ${entry.manifest.version} |`,
    `| 源码 | \`${dir ?? pkg}\`（包 \`${pkg}\`） |`,
    `| 作用范围 | ${display.scope ?? "—"} |`,
    `| 默认开启 | ${display.defaultEnabled === undefined ? "—" : display.defaultEnabled ? "是" : "否"} |`,
    `| 用户可停用 | ${display.canDisable === undefined ? "—" : display.canDisable ? "是" : "否"} |`,
    "", "## 提供的服务", "",
    ...(provides.length > 0 ? list(provides) : ["没有。"]),
    "", "## 依赖的服务", "",
    ...(required.length + optional.length > 0 ? [...list(required, (item) => `\`${item}\`（必需）`), ...list(optional, (item) => `\`${item}\`（可选）`)] : ["没有。"]),
  ];
  const host = behavior.host ?? { required: [], optional: [] };
  if ((host.required?.length ?? 0) + (host.optional?.length ?? 0) > 0) {
    lines.push("", "## 需要的 Host 能力", "", ...list(host.required ?? [], (item) => `\`${item}\`（必需）`), ...list(host.optional ?? [], (item) => `\`${item}\`（可选）`));
  }
  lines.push("", "## 注册的工具", "", ...(tools.length > 0 ? list(tools) : ["没有。"]));
  if (entry.id === "sandbox-appcontainer" || entry.id === "pwsh-tools") {
    lines.push("", "## AppContainer 写回", "",
      "在 AppContainer 中，`pwsh` 只有正常以 0 退出才回写副本中新增和修改的普通文件。非零退出、超时或取消时，结果会说明副本改动已丢弃，工作区未改变。",
      "", "删除和重命名不会同步，原路径保留，改名目标不会写回。生成目录（如 node_modules、dist、coverage）整棵跳过并报告。其他新增和修改通过冲突检查后照常写回。写入失败时尝试回滚，无法恢复的路径会列在错误中。结果最多列出 10 个跳过项，改名显示为「原路径 → 新路径」。");
  }
  if (events.length > 0) lines.push("", "## 登记的事件类型", "", ...list(events));
  lines.push(
    "", "## 谁依赖它", "",
    ...(dependents.length > 0
      ? dependents.map(({ other, needs, wants }) => `- [\`${other.id}\`](${other.id}.md)：${[...needs.map((service) => `\`${service}\`（必需）`), ...wants.map((service) => `\`${service}\`（可选）`)].join("、")}`)
      : ["没有别的插件依赖它提供的服务。"]),
    "", "## 改动何时生效", "",
    `替换或停用这个插件：${TIMING_TEXT[timing.effective]}。原因：${timing.reason}。`,
  );
  return `${lines.join("\n")}\n`;
}

function renderPluginIndex(ctx) {
  const rows = (group) => ctx.catalog
    .filter((entry) => groupOf(entry, ctx.timing) === group)
    .map((entry) => {
      const behavior = entry.manifest.behaviors[0];
      const tools = entry.manifest.contributions.tools ?? [];
      const summary = [`${entry.manifest.display?.description ?? ""}`, tools.length > 0 ? `工具：${tools.map((tool) => `\`${tool}\``).join("、")}` : ""].filter(Boolean).join("；");
      return `| [\`${entry.id}\`](${entry.id}.md) | ${entry.manifest.display?.title ?? ""} | ${summary} | ${(behavior.provides ?? []).map((item) => `\`${item}\``).join("、")} | ${TIMING_TEXT[timingFor(entry, ctx).effective].replace(/（.*）/, "")} |`;
    });
  const lines = [
    "# 内置插件一览", "",
    "什么时候读：想知道有哪些内置插件、哪个负责什么、改它何时生效时。每个条目一页，条目 id 就是 `patch.yml` 里 `target` 写的名字。", "",
    GENERATED, "",
    "- 内核：Agent 循环、上下文、审批这类，替换后要等没有对话在运行时才换上。",
    "- 工具：只注册工具的插件，替换后下一步就生效，除非它提供了别的插件依赖的服务。",
    "- Host：跑在 Host 进程里的插件，改动要重启应用。",
  ];
  for (const group of ["内核", "工具", "Host"]) {
    lines.push("", `## ${group}`, "", "| 条目 id | 名称 | 做什么 | 提供的服务 | 改动生效 |", "| --- | --- | --- | --- | --- |", ...rows(group));
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// 渲染、写入、比较

/** 全部生成物：相对 DOCS_ROOT 的路径 → 内容。`catalog` 可以传入别的目录（测试用），缺省读 Host 构建。 */
export async function renderActspaceDocs({ root = repoRoot, catalog, hostModules } = {}) {
  const files = new Map();
  const pages = readSdkApi(root);
  for (const page of pages) files.set(`references/api/${page.capability.slug}.md`, renderApiPage(page));
  files.set("references/api/index.md", renderApiIndex(pages));

  const host = hostModules ?? await loadHostModules(root);
  const entries = catalog ?? host.catalog;
  const ctx = { catalog: entries, table: packageTable(root), classifyEffective: host.classifyEffective, timing: host.effectiveTimingOf(entries) };
  for (const entry of entries) files.set(`references/plugins/${entry.id}.md`, renderPluginPage(entry, ctx));
  files.set("references/plugins/index.md", renderPluginIndex(ctx));
  return files;
}

const GENERATED_DIRS = ["references/api", "references/plugins"];

function existingFiles(outRoot) {
  const found = [];
  for (const dir of GENERATED_DIRS) {
    const full = path.join(outRoot, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full)) if (name.endsWith(".md")) found.push(`${dir}/${name}`);
  }
  return found;
}

/** 写入生成物，并删掉两个目录里已经不再生成的旧页。 */
export function writeActspaceDocs(files, outRoot) {
  for (const stale of existingFiles(outRoot)) if (!files.has(stale)) fs.rmSync(path.join(outRoot, stale));
  for (const [rel, content] of files) {
    const target = path.join(outRoot, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/** 比较生成物和磁盘上的文件，返回问题清单（空 = 最新）。 */
export function checkActspaceDocs(files, outRoot) {
  const problems = [];
  for (const [rel, content] of files) {
    const target = path.join(outRoot, rel);
    if (!fs.existsSync(target)) problems.push(`缺少 ${rel}`);
    else if (fs.readFileSync(target, "utf8") !== content) problems.push(`${rel} 已过期`);
  }
  for (const stale of existingFiles(outRoot)) if (!files.has(stale)) problems.push(`${stale} 不再生成，应删除`);
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outRoot = path.join(repoRoot, DOCS_ROOT);
  exitIfBuildMissing(repoRoot, HOST_BUILD_OUTPUT);
  const files = await renderActspaceDocs();
  if (process.argv.includes("--check")) {
    const problems = checkActspaceDocs(files, outRoot);
    if (problems.length > 0) {
      console.error(`${DOCS_ROOT} 的生成文档不是最新：\n${problems.map((item) => `  - ${item}`).join("\n")}\n${regenerateHint("pnpm generate:actspace-docs")}`);
      process.exit(1);
    }
    console.log(`actspace-docs 生成文档是最新的（${files.size} 页）`);
  } else {
    writeActspaceDocs(files, outRoot);
    console.log(`wrote ${files.size} pages under ${DOCS_ROOT}/references/{api,plugins}`);
  }
}
