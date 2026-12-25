// 前端设计 token 防回流检查：renderer 组件的字号、圆角、层级、时长必须来自 token，
// 且组件引用的 text-act-* / rounded-act-* / shadow-act-* / z-(--act-z-*) 必须在样式层有定义。
// 另有少量 CSS 块规则（CSS_BLOCK_RULES），守住个别选择器里的禁用值和必要行为。
// 颜色契约（tokens、强调色、黑白与任意值颜色）由 check-frontend-theme-colors.mjs 负责；这里只拦 Tailwind 调色板色名和旧的彩色焦点环。
// 基础组件约束（16 S8）：原生 <button> 按文件不超过基线；createPortal、role="dialog"、原生复选框（type="checkbox"）和 role="switch" 只能写在 components/ui/。
// 间距任意值（p-[7px] / gap-[3px] 等）按文件不超过 scripts/spacing-literal-baseline.json 的基线，desktop 与 web 各一组。
// 图标约束（token 规范 §12）：JSX 里不写 strokeWidth（lucide 统一默认线宽，手绘 SVG 按文件登记）；lucide 导入不用别名和同义图标（LUCIDE_ICON_RENAMES）。
// 悬停显隐（组件规范 §8）：group-hover…:opacity-100 / :hidden 这类类名，同一个字符串里要有同一个工具类的聚焦变体，没有例外表。
// 拼类名（token 规范 §11）：className 上不直接写模板字符串，用 cn(...)，没有例外表。
// 循环动画（动画规范 §2）：infinite 的动画，关键帧里只能动 transform / translate / rotate / scale / opacity；存量例外登记在 LOOP_ANIMATION_ALLOWLIST。
// 扫描根是一个列表（SCAN_PROFILES）：desktop = apps/desktop/src/renderer，web = apps/web/src（目录不存在时静默跳过）。
// 每个根读自己的 token 定义；web 的原生 <button> 和上面几种只能写在基础组件里的写法只允许在 apps/web/src/ui/，其余基线为 0，没有字面量例外。
// 规范见 docs/design-docs/frontend/front-视觉token规范.md 和 front-web-pwa客户端规范.md §1。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererRoot = path.join(repoRoot, "apps/desktop/src/renderer");
export const NATIVE_BUTTON_BASELINE_PATH = path.join(repoRoot, "scripts/native-button-baseline.json");
export const SPACING_LITERAL_BASELINE_PATH = path.join(repoRoot, "scripts/spacing-literal-baseline.json");
const UI_PRIMITIVES_DIR = "components/ui/";

// 精确到「文件 + 匹配串」的例外；每条都要能说清为什么不用 token。
export const LITERAL_ALLOWLIST = new Map([
  // 1–3px 的细进度条、时间轴刻度和指示点：圆角跟随元素厚度，不属于组件圆角档位。
  ["components/trajectory/TrajectoryTimeline.tsx", ["rounded-[1px]"]],
  ["components/review/ReviewDiffCanvas.tsx", ["rounded-[2px]"]],
  ["components/ContextPopup.tsx", ["rounded-[3px]"]],
  ["components/workspace/workspaceOpenTool.tsx", ["rounded-[3px]"]],
  // 手绘 SVG 的线宽：轨迹 kind 图标对标 DSH 的 16px viewBox / 1px 线；文件类型和品牌 glyph 有自己的几何；环形图不是图标。
  ["components/trajectory/kind-icons.tsx", ["strokeWidth={strokeWidth}", "strokeWidth={1}", "strokeWidth={1.4}", 'strokeWidth="1.8"', "strokeWidth={2}"]],
  ["components/files/FileTypeIcon.tsx", ['strokeWidth="2.38"', 'strokeWidth="1.2"', 'strokeWidth="1.35"']],
  ["components/settings/ProviderLogo.tsx", ['strokeWidth="1.8"']],
  ["components/space/blocks/ActSpaceMark.tsx", ['strokeWidth="40"']],
  ["components/stats/stats-ui.tsx", ['strokeWidth="15"', "strokeWidth={highlighted === index ? 18 : 15}"]],
  // 资源占用迷你折线：基线 1px、曲线 1.5px，与悬浮窗 public/monitor/monitor.css 一致。
  ["components/settings/resources/ResourceUsageSection.tsx", ['strokeWidth="1"', 'strokeWidth="1.5"']],
]);

// lucide 图标：别名 → 规范名（别名只是 re-export，渲染出的 class 仍是规范名），以及同义图标 → 本仓库首选。见 token 规范 §12。
export const LUCIDE_ICON_RENAMES = new Map([
  ["AlertCircle", "CircleExclamationPoint"],
  ["CircleAlert", "CircleExclamationPoint"],
  ["AlertTriangle", "TriangleExclamationPoint"],
  ["TriangleAlert", "TriangleExclamationPoint"],
  ["ShieldAlert", "ShieldExclamationPoint"],
  ["CheckCircle2", "CircleCheck"],
  ["CircleHelp", "CircleQuestionMark"],
  ["Loader2", "LoaderCircle"],
  ["MoreHorizontal", "Ellipsis"],
  ["Trash2", "Trash"],
  ["Code2", "CodeXml"],
  ["FileCode2", "FileCodeCorner"],
  ["BarChart3", "ChartColumn"],
  ["AlignLeft", "TextAlignStart"],
  ["WrapText", "TextWrap"],
  ["ArchiveRestore", "ArchiveArrowUp"],
  // 同义图标
  ["Terminal", "SquareTerminal"],
  ["TerminalSquare", "SquareTerminal"],
  ["SquareArrowOutUpRight", "ExternalLink"],
  ["RotateCw", "RefreshCw"],
]);

export const RULES = [
  { id: "font-size-literal", pattern: /(?<![\w-])text-\[\d+(?:\.\d+)?px\]/g, hint: "字号用 text-act-{xxs,xs,sm,md,base,lg,head,xl,title}" },
  {
    id: "line-height-literal",
    pattern: /(?<![\w-])leading-\[[^\]]+\]/g,
    hint: "行高用 leading-{none,4,4.5,5,5.5,snug,normal,relaxed}（token 规范 §5.4）",
  },
  {
    id: "font-weight-off-scale",
    pattern: /(?<![\w-])font-(?:thin|extralight|light|bold|extrabold|black)(?![\w-])/g,
    hint: "字重只用 font-normal / font-medium / font-semibold（token 规范 §5.5）",
  },
  {
    id: "tailwind-default-font-size",
    pattern: /(?<![\w\-[])(?:[\w-]*(?:\[[^\]]*\])?:)*text-(?:xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/g,
    hint: "Tailwind 默认字号与规范档位同名不同值，改用 text-act-*",
  },
  { id: "radius-literal", pattern: /(?<![\w-])rounded(?:-[a-z]{1,2})?-\[[^\]]+\]/g, hint: "圆角用 rounded-act-{xs,sm,md,group,lg,xl,pill}" },
  { id: "z-index-literal", pattern: /(?<![\w-])z-\[(?:\d*[3-9]\d*|\d{2,})\]/g, hint: "层级用 z-(--act-z-*)；组件内局部叠放用 z-1 / z-2" },
  { id: "cold-shadow", pattern: /rgba\(\s*31\s*,\s*45\s*,\s*61/g, hint: "阴影用 shadow-act-*（暖色基底）" },
  { id: "duration-literal", pattern: /(?<![\w-])duration-(?:\[[^\]]+\]|\d+)(?![\w-])/g, hint: "时长用 duration-(--motion-{fast,base,slow})" },
  {
    // 入场动画（rise-in、fade-in）播完就不再作用在元素上。fill mode 写 both / forwards 的话，这个元素一直单独占一个合成层，
    // 里面的文字是灰度抗锯齿，和别处不一样；rise-in 还会留下一个 transform，里面的内容当不了浏览器的滚动锚点，往上翻历史时正文会跳。
    id: "entry-animation-retained",
    pattern: /(?<![\w-])animate-\[(?:rise-in|fade-in)(?:_[^\]_]+)*_(?:both|forwards)(?:_[^\]_]+)*\]/g,
    hint: "入场动画（rise-in、fade-in）的 fill mode 用 backwards，不用 both / forwards（front-中间消息区规范「入场动画」）",
  },
  {
    // 消息行根元素上的 animation 只用来做入场（conversation/entry-animation.ts），换了别的关键帧也一样不能留着。
    // 查的是和 message-row 写在同一个类名字符串里的 animate-[…]，写在前面后面都算；rise-in、fade-in 归上一条。
    id: "message-row-animation-retained",
    pattern:
      /(?<=(?<![\w-])message-row(?![\w-])[^"'`\n]*)(?<![\w-])animate-\[(?!(?:rise-in|fade-in)_)[^\]_]+(?:_[^\]_]+)*_(?:both|forwards)(?:_[^\]_]+)*\]|(?<![\w-])animate-\[(?!(?:rise-in|fade-in)_)[^\]_]+(?:_[^\]_]+)*_(?:both|forwards)(?:_[^\]_]+)*\](?=[^"'`\n]*(?<![\w-])message-row(?![\w-]))/g,
    hint: "消息行的入场动画 fill mode 用 backwards，不用 both / forwards（front-中间消息区规范「入场动画」）",
  },
  {
    id: "palette-color-literal",
    pattern:
      /(?<![\w-])(?:text|bg|border(?:-[xytblrse])?|divide|outline|ring(?:-offset)?|fill|stroke|from|to|via|accent|caret|shadow|decoration|placeholder)-(?:red|green|blue|amber|emerald|sky|yellow|gray|slate|zinc|neutral|stone|orange|lime|teal|cyan|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?![\w-])/g,
    hint: "颜色用语义 token 类（text-text-* / bg-surface-* / text-danger / bg-operational 等），不用 Tailwind 调色板",
  },
  {
    id: "focus-ring-legacy",
    pattern: /focus(?:-visible|-within)?:(?:border|ring|outline)-(?:blue|green|sky|emerald)-/g,
    hint: "焦点环用 ring-focus-ring / outline-focus-ring，不用彩色焦点环",
  },
  {
    id: "icon-stroke-width-literal",
    pattern: /(?<![\w-])strokeWidth=(?:\{[^}]*\}|"[^"]*"|'[^']*')/g,
    hint: "lucide 图标不传 strokeWidth，统一用默认线宽；手绘 SVG 的线宽按文件登记在 LITERAL_ALLOWLIST",
  },
  {
    // 只看直接写在属性上的模板字符串（className、iconClassName 这类）。cn(...) 里面由固定文字加一个值拼成的类名
    // （`is-${kind}`）不算：那是一个类名，不是拼几个类名。
    id: "classname-template-literal",
    pattern: /(?<![\w$])\w*[cC]lassName=\{\s*`/g,
    hint: '拼类名用 cn(...)，条件写成 cond && "…"，不用模板字符串（token 规范 §11）',
  },
];

// CSS 块规则：只对 `file` 中精确命中 `selector` 的块生效。
// 选择器必须位于行首（允许缩进），后面直接跟 `{`；`.a.is-x {`、`.parent .a {`、`.a, .b {` 都不算命中。
// forbid 对每个命中的块逐一检查；require 只要在任一命中的块里出现即可（允许 @media 中的覆盖块）。
export const CSS_BLOCK_RULES = [
  {
    id: "tool-log-running-no-operational",
    file: "styles/base.css",
    // 扫光颜色写在 .tool-log-shimmer::after（窗口里的高亮文字）里，几个块都要守。
    selector: [".tool-log-text-running", ".tool-log-shimmer", ".tool-log-shimmer::after"],
    forbid: [/--act-color-operational/],
    require: [],
    hint: "运行中的工具日志用中性墨色扫光，不用 operational（绿色）",
  },
  {
    id: "tool-log-running-reduced-motion",
    file: "styles/base.css",
    // 全局兜底只把动画缩到 0.01ms，扫光层仍会停在原地，所以 reduced motion 下要整个隐藏。
    selector: ".tool-log-shimmer",
    forbid: [],
    require: [/display\s*:\s*none/],
    hint: "prefers-reduced-motion 下隐藏工具日志的扫光层（display: none）",
  },
  {
    id: "file-diff-content-bounded-scroll",
    file: "styles/diff.css",
    selector: ".file-diff-content",
    forbid: [],
    require: [/max-height\s*:\s*\d/, /overflow-y\s*:\s*auto/, /overflow-x\s*:\s*auto/],
    hint: "展开的 diff 必须在有界的滚动区域内（max-height + overflow-y: auto），长行横向滚动（overflow-x: auto）",
  },
  {
    id: "markdown-stream-fade-retained",
    file: "styles/markdown.css",
    // 流式新块的淡入。留在块上的话，流式期间每个块各占一个合成层，结束的那一下整条回复文字的抗锯齿方式一起变。
    selector: '&[data-streaming="true"] > *',
    forbid: [/\b(?:both|forwards)\b/],
    require: [],
    hint: "流式新块的淡入 fill mode 用 backwards，不用 both / forwards（front-中间消息区规范「入场动画」）",
  },
];

// 样式文件里的 font-size 只能引用 token 或相对值（token 规范 §5.3）：
// var(--…)、inherit、0、em；px / rem 字面量报错。轨迹页是数据密集页，有自己的小字号白名单，整个文件豁免。
export const CSS_FONT_SIZE_EXEMPT_FILES = new Set(["styles/trajectory.css"]);
const CSS_FONT_SIZE_LITERAL = /font-size\s*:\s*([^;}]*\d(?:\.\d+)?(?:px|rem)[^;}]*)/g;

/** 样式文件里写死的 font-size；返回 { rule, match, line, hint }[]。 */
export function checkCssFontSizes(relative, source, exempt = CSS_FONT_SIZE_EXEMPT_FILES) {
  if (exempt.has(relative)) return [];
  const code = stripComments(source);
  const violations = [];
  for (const match of code.matchAll(CSS_FONT_SIZE_LITERAL)) {
    // var(--x, 13px) 这种回退值不算字面量
    if (/^\s*var\(/.test(match[1])) continue;
    violations.push({ rule: "css-font-size-literal", match: match[0].trim(), line: lineOf(code, match.index), hint: "样式文件里的字号用 var(--text-act-*)；行内元素用 em（token 规范 §5.3）" });
  }
  return violations;
}

// 只允许写在 components/ui/ 里的写法：业务组件用 ui/Dialog、ui/Popover 等原语，不自己 portal、不自己声明对话框；
// 复选框和开关也一样，业务组件不自己画（整块可点的勾选行、勾选 chip 是 role="checkbox" 的按钮，不在这两条里）。
export const UI_ONLY_RULES = [
  { id: "create-portal-outside-ui", pattern: /(?<![\w$])createPortal(?![\w$])/g, hint: "弹层用 components/ui/ 的原语（Dialog / Popover / Menu），不在业务组件里 createPortal" },
  { id: "role-dialog-outside-ui", pattern: /role\s*[=:]\s*\{?\s*["'`]dialog["'`]/g, hint: "对话框用 components/ui/Dialog，浮层用 ui/Popover；不在业务组件里写 role=\"dialog\"" },
  { id: "native-checkbox-outside-ui", pattern: /(?<![\w$-])type\s*=\s*\{?\s*["'`]checkbox["'`]/g, hint: "复选框用 components/ui/Checkbox，不在业务组件里写 <input type=\"checkbox\">" },
  { id: "role-switch-outside-ui", pattern: /role\s*[=:]\s*\{?\s*["'`]switch["'`]/g, hint: "开关用 components/ui/Switch，不在业务组件里写 role=\"switch\"" },
];

// UI_ONLY_RULES 的例外，精确到「文件 + 规则」；每条都要能说清原因。
export const UI_ONLY_ALLOWLIST = new Map([
  // 批注胶囊保留 Radix HoverCard（悬停预览），卡片里有可操作的按钮，所以标成 dialog。
  ["components/composer/ResponseAnnotationPill.tsx", ["role-dialog-outside-ui"]],
]);

/**
 * 扫描根配置。root 相对仓库根；styleFiles 为 null 表示读 styles/ 下全部 css。
 * 例外表和 CSS 块规则只属于 desktop；web 全部为空（不允许字面量例外）。
 */
export const DESKTOP_PROFILE = {
  name: "desktop",
  root: "apps/desktop/src/renderer",
  primitivesDir: UI_PRIMITIVES_DIR,
  styleFiles: null,
  literalAllowlist: LITERAL_ALLOWLIST,
  uiOnlyAllowlist: UI_ONLY_ALLOWLIST,
  cssBlockRules: CSS_BLOCK_RULES,
  checkCssFontSizes: true,
};
export const WEB_PROFILE = {
  name: "web",
  root: "apps/web/src",
  primitivesDir: "ui/",
  styleFiles: ["styles/tailwind.css", "styles/tokens.css"],
  literalAllowlist: new Map(),
  uiOnlyAllowlist: new Map(),
  cssBlockRules: [],
  // 字号收敛只做了 desktop，web 的样式文件不检查
  checkCssFontSizes: false,
};
export const SCAN_PROFILES = [DESKTOP_PROFILE, WEB_PROFILE];

// 组件中引用的 token 类 → 需要在 tailwind.css / tokens.css 中存在的变量名。
const TOKEN_REFERENCES = [
  { pattern: /(?<![\w-])text-act-([a-z0-9]+)(?![\w-])/g, variable: (name) => `--text-act-${name}` },
  { pattern: /(?<![\w-])rounded(?:-[a-z]{1,2})?-act-([a-z0-9]+)(?![\w-])/g, variable: (name) => `--radius-act-${name}` },
  { pattern: /(?<![\w-])shadow-act-([a-z0-9]+)(?![\w-])/g, variable: (name) => `--shadow-act-${name}` },
  { pattern: /var\((--(?:act|motion)-[a-z0-9-]+)\)|\((--(?:act|motion)-[a-z0-9-]+)\)/g, variable: (_name, match) => match[1] ?? match[2] },
];

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

/** 检查单个文件的写死值；返回 { rule, match, line, hint }[]。 */
export function checkSource(relative, source, profile = DESKTOP_PROFILE) {
  const allowed = profile.literalAllowlist.get(relative) ?? [];
  const code = stripComments(source);
  const violations = [];
  for (const rule of RULES) {
    for (const match of code.matchAll(rule.pattern)) {
      if (allowed.includes(match[0])) continue;
      violations.push({ rule: rule.id, match: match[0], line: lineOf(code, match.index), hint: rule.hint });
    }
  }
  return violations;
}

/** UI_ONLY_RULES 里的写法（createPortal、role="dialog"、原生复选框、role="switch"）是否写在了 components/ui/ 之外；返回 { rule, match, line, hint }[]。 */
export function checkUiOnly(relative, source, profile = DESKTOP_PROFILE) {
  if (relative.startsWith(profile.primitivesDir)) return [];
  const allowed = profile.uiOnlyAllowlist.get(relative) ?? [];
  const code = stripComments(source);
  const violations = [];
  for (const rule of UI_ONLY_RULES) {
    if (allowed.includes(rule.id)) continue;
    for (const match of code.matchAll(rule.pattern)) {
      violations.push({ rule: rule.id, match: match[0], line: lineOf(code, match.index), hint: rule.hint.replaceAll(UI_PRIMITIVES_DIR, profile.primitivesDir) });
    }
  }
  return violations;
}

/** `import { … } from "lucide-react"` 里是否用了别名或同义图标；返回 { rule, match, line, hint }[]。 */
export function checkLucideImports(relative, source, renames = LUCIDE_ICON_RENAMES) {
  if (!/\.tsx?$/.test(relative)) return [];
  const code = stripComments(source);
  const violations = [];
  for (const statement of code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']lucide-react["']/g)) {
    for (const specifier of statement[1].split(",")) {
      const imported = specifier.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
      const replacement = renames.get(imported);
      if (!replacement) continue;
      violations.push({ rule: "lucide-icon-rename", match: imported, line: lineOf(code, statement.index), hint: `lucide 图标用 ${replacement}（见 token 规范 §12 的图标表）` });
    }
  }
  return violations;
}

// 悬停时的显隐在键盘聚焦时也要生效（组件规范 §8）。只看下面这些管显隐的工具类，悬停时变色、变底色不算。
const HOVER_VISIBILITY_PATTERN =
  /(?<![\w-])group-hover(?:\/[\w-]+)?:(opacity-100|opacity-0|hidden|invisible|visible|inline-flex|inline-block|inline|flex|block|grid)(?![\w-])/g;
const FOCUS_VARIANT_SOURCE = String.raw`(?:group-focus-within|group-focus-visible|group-focus|(?:group-)?has-\[:focus(?:-visible|-within)?\]|focus-within|focus-visible|focus)(?:\/[\w-]+)?`;

/**
 * `group-hover…:opacity-100` 这类悬停时的显隐，同一个类名字符串里有没有带同一个工具类的聚焦变体；
 * 没有的就是鼠标看得到、键盘看不到。返回 { rule, match, line, hint }[]。
 */
export function checkHoverOnlyVisibility(relative, source) {
  if (!/\.tsx?$/.test(relative)) return [];
  const code = stripComments(source);
  const violations = [];
  for (const match of code.matchAll(HOVER_VISIBILITY_PATTERN)) {
    const start = Math.max(...['"', "'", "`", "\n"].map((edge) => code.lastIndexOf(edge, match.index))) + 1;
    const length = code.slice(match.index).search(/["'`\n]/);
    const classes = code.slice(start, length === -1 ? code.length : match.index + length);
    if (new RegExp(String.raw`(?<![\w-])${FOCUS_VARIANT_SOURCE}:${match[1]}(?![\w-])`).test(classes)) continue;
    violations.push({
      rule: "hover-only-visibility",
      match: match[0],
      line: lineOf(code, match.index),
      hint: `悬停时的显隐在键盘聚焦时也要生效：同一个类名字符串里补上 group-has-[:focus-visible]:${match[1]}、group-focus-within:${match[1]} 或 focus-visible:${match[1]}（组件规范 §8）`,
    });
  }
  return violations;
}

/** 文件里原生 `<button` 的个数（不含注释）；components/ui/ 不计数。 */
export function countNativeButtons(relative, source, primitivesDir = UI_PRIMITIVES_DIR) {
  if (relative.startsWith(primitivesDir) || !relative.endsWith(".tsx")) return 0;
  return stripComments(source).match(/<button(?![\w-])/g)?.length ?? 0;
}

/**
 * 按文件计数对照基线：超过基线（含基线里没有的新文件）是错误；低于基线只提示收紧。
 * `label` 是被计数的东西（出现在报错里），`hint` 是超标时的建议。返回 { errors: string[], notices: string[] }。
 */
export function checkCountBaseline(counts, baseline, { label, hint }) {
  const errors = [];
  const notices = [];
  for (const [relative, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    const limit = baseline[relative] ?? 0;
    if (count > limit) {
      errors.push(`${relative} 有 ${count} 个${label}，基线是 ${limit} — ${hint}`);
    } else if (count < limit) {
      notices.push(`${relative} ${label} 从 ${limit} 降到 ${count}，可以收紧基线`);
    }
  }
  for (const relative of Object.keys(baseline).sort()) {
    if (!counts.has(relative) && baseline[relative] > 0) notices.push(`${relative} 已不存在或没有${label}，可以从基线删除`);
  }
  return { errors, notices };
}

/** 原生按钮数量对照基线。 */
export function checkNativeButtons(counts, baseline, primitivesDir = UI_PRIMITIVES_DIR) {
  return checkCountBaseline(counts, baseline, {
    label: "原生 <button>",
    hint: `用 ${primitivesDir} 的 Button / IconButton；确实需要原生按钮时说明原因并更新基线`,
  });
}

export function loadNativeButtonBaseline(baselinePath = NATIVE_BUTTON_BASELINE_PATH) {
  return JSON.parse(fs.readFileSync(baselinePath, "utf8"));
}

// 间距任意值：margin / padding / gap / space / inset 的 `-[Npx]`（含负值与 `-ml-[…]`）。宽高、max-w 等尺寸任意值不算，见 token 规范 §11。
const SPACING_LITERAL_PATTERN = /(?<![\w-])-?(?:[mp][xytblrse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|left|right|bottom)-\[-?\d+(?:\.\d+)?px\]/g;

/** 文件里间距任意值的个数（不含注释）。 */
export function countSpacingLiterals(relative, source) {
  if (!/\.tsx?$/.test(relative)) return 0;
  return stripComments(source).match(SPACING_LITERAL_PATTERN)?.length ?? 0;
}

/** 间距任意值数量对照基线（token 规范 §6：存量只减不增）。 */
export function checkSpacingLiterals(counts, baseline) {
  return checkCountBaseline(counts, baseline, {
    label: "间距任意值（p-[7px] / gap-[3px] 这类）",
    hint: "间距用 Tailwind 刻度（4px 网格，p-0.5 = 2px 起步）；确实要对齐某个像素时说明原因并更新基线",
  });
}

/** 基线文件按扫描根分组：{ desktop: { "components/A.tsx": 2 }, web: { … } }。 */
export function loadSpacingLiteralBaseline(baselinePath = SPACING_LITERAL_BASELINE_PATH) {
  return JSON.parse(fs.readFileSync(baselinePath, "utf8"));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 截取 `selector {…}` 的块体；返回 { body, line }[]。 */
export function findCssBlocks(source, selector) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const blocks = [];
  for (const match of code.matchAll(new RegExp(`^[ \\t]*${escapeRegExp(selector)}\\s*\\{`, "gm"))) {
    const open = match.index + match[0].length;
    const close = code.indexOf("}", open);
    const body = code.slice(open, close === -1 ? code.length : close);
    // 块体截到第一个 `}`；嵌套规则会让截取失真，直接标记出来，由调用方报错。
    blocks.push({ body, line: lineOf(code, match.index), nested: body.includes("{") });
  }
  return blocks;
}

/** 对一个 CSS 文件运行适用的块规则；返回 { rule, match, line, hint }[]。 */
export function checkCssBlocks(relative, source, rules = CSS_BLOCK_RULES) {
  const violations = [];
  for (const rule of rules.filter((item) => item.file === relative)) {
    const selectors = Array.isArray(rule.selector) ? rule.selector : [rule.selector];
    for (const selector of selectors) {
      const blocks = findCssBlocks(source, selector);
      if (blocks.length === 0) {
        violations.push({ rule: rule.id, match: `找不到选择器 ${selector}`, line: 0, hint: rule.hint });
        continue;
      }
      for (const block of blocks) {
        if (block.nested) violations.push({ rule: rule.id, match: `${selector} 块内有嵌套规则，脚本无法准确截取`, line: block.line, hint: rule.hint });
        for (const pattern of rule.forbid) {
          const found = block.body.match(pattern);
          if (found) violations.push({ rule: rule.id, match: found[0], line: block.line, hint: rule.hint });
        }
      }
      for (const pattern of rule.require) {
        if (!blocks.some((block) => pattern.test(block.body))) {
          violations.push({ rule: rule.id, match: `缺少 ${pattern.source}`, line: blocks[0].line, hint: rule.hint });
        }
      }
    }
  }
  return violations;
}

// 循环动画的关键帧里能动的属性：浏览器把元素画好一次，之后只搬动那张图。别的属性（背景、渐变角度、阴影、宽高、自定义属性……）每一帧都要重画。
const LOOP_ANIMATION_PROPERTIES = new Set(["transform", "translate", "rotate", "scale", "opacity", "animation-timing-function"]);
// Tailwind 自带的关键帧，都只动 transform / opacity。
const TAILWIND_KEYFRAMES = new Set(["spin", "ping", "pulse", "bounce"]);
// 存量例外：扫描根 → 关键帧名。只减不增。
export const LOOP_ANIMATION_ALLOWLIST = new Map([
  // 手机端过程行的文字扫光还在动 background-position，待改成桌面端 .tool-log-shimmer 的写法（docs/exec-plans/tech-debt-tracker.md）。
  ["web", ["web-shimmer"]],
]);

/** 样式里的全部关键帧：名字 → 动到的属性。同名的合并。 */
export function collectKeyframes(styleSources) {
  const keyframes = new Map();
  for (const source of styleSources) {
    const code = stripComments(source);
    for (const match of code.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      const start = match.index + match[0].length;
      let depth = 1;
      let end = start;
      while (end < code.length && depth > 0) {
        if (code[end] === "{") depth++;
        else if (code[end] === "}") depth--;
        end++;
      }
      const properties = keyframes.get(match[1]) ?? new Set();
      for (const property of code.slice(start, end).matchAll(/(?<=[{;]\s*)([\w-]+)\s*:/g)) properties.add(property[1]);
      keyframes.set(match[1], properties);
    }
  }
  return keyframes;
}

/**
 * 循环动画只能动 transform / opacity 这一类属性。查 CSS 的 animation 声明和组件里的 animate-[…_infinite]。
 * animation-name、animation-iteration-count 单独写时看不出是不是和别处拼成循环，一律按循环算。
 * 找不到关键帧的循环动画也报：查不了就等于没查。
 */
export function checkLoopAnimations(source, keyframes, allowed = []) {
  const code = stripComments(source);
  const violations = [];
  const report = (index, match, hint) => violations.push({ rule: "loop-animation-repaints", match, line: lineOf(code, index), hint });
  const checkLayer = (index, words) => {
    const known = words.filter((word) => keyframes.has(word));
    if (known.length === 0) {
      if (!words.some((word) => TAILWIND_KEYFRAMES.has(word))) report(index, words.join(" "), "循环动画找不到对应的 @keyframes，没法检查它动了什么（front-动画规范 §2）");
      return;
    }
    for (const name of known) {
      if (allowed.includes(name)) continue;
      const bad = [...keyframes.get(name)].filter((property) => !LOOP_ANIMATION_PROPERTIES.has(property));
      if (bad.length > 0) report(index, name, `循环动画每一帧都在改 ${bad.join("、")}，浏览器要一直重画；只动 transform / opacity（front-动画规范 §2）`);
    }
  };
  const layers = (value) => value.split(/,(?![^(]*\))/).map((layer) => layer.trim().split(/\s+/));
  for (const block of code.matchAll(/[^{}]*/g)) {
    const names = [...block[0].matchAll(/(?<![\w-])animation(-name)?\s*:\s*([^;}"'`]+)/g)];
    const loopedApart = /(?<![\w-])animation-iteration-count\s*:[^;]*\binfinite\b/.test(block[0]);
    for (const match of names) {
      for (const words of layers(match[2])) {
        if (words[0] === "none" || !(match[1] || loopedApart || words.includes("infinite"))) continue;
        checkLayer(block.index + match.index, words);
      }
    }
  }
  for (const match of code.matchAll(/(?<![\w-])animate-\[([^\]]*infinite[^\]]*)\]/g)) {
    for (const words of layers(match[1].replaceAll("_", " "))) if (words.includes("infinite")) checkLayer(match.index, words);
  }
  return violations;
}

/** 收集样式层定义过的 CSS 变量名。 */
export function collectDefinedVariables(styleSources) {
  const defined = new Set();
  for (const source of styleSources) {
    for (const match of source.matchAll(/(--[a-z0-9-]+)\s*:/g)) defined.add(match[1]);
  }
  return defined;
}

/** 检查组件引用的 token 是否已定义；返回 { match, variable, line }[]。 */
export function checkTokenReferences(relative, source, defined) {
  const code = stripComments(source);
  const missing = [];
  for (const reference of TOKEN_REFERENCES) {
    for (const match of code.matchAll(reference.pattern)) {
      const variable = reference.variable(match[1], match);
      if (!variable || defined.has(variable)) continue;
      missing.push({ match: match[0], variable, line: lineOf(code, match.index) });
    }
  }
  return missing;
}

function collectFiles(directory, pattern = /\.tsx?$/) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "test") files.push(...collectFiles(absolute, pattern));
    } else if (pattern.test(entry.name)) files.push(absolute);
  }
  return files;
}

/** renderer 各文件的原生按钮数（只列大于 0 的）。 */
export function collectNativeButtonCounts(root = rendererRoot, primitivesDir = UI_PRIMITIVES_DIR) {
  const counts = new Map();
  for (const file of collectFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    const count = countNativeButtons(relative, fs.readFileSync(file, "utf8"), primitivesDir);
    if (count > 0) counts.set(relative, count);
  }
  return counts;
}

/** 各文件的间距任意值数（只列大于 0 的）。 */
export function collectSpacingLiteralCounts(root = rendererRoot) {
  const counts = new Map();
  for (const file of collectFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    const count = countSpacingLiterals(relative, fs.readFileSync(file, "utf8"));
    if (count > 0) counts.set(relative, count);
  }
  return counts;
}

export function runCheck(
  root,
  baseline = loadNativeButtonBaseline(),
  notices = [],
  profile = DESKTOP_PROFILE,
  spacingBaseline = loadSpacingLiteralBaseline()[profile.name] ?? {},
) {
  root = root ?? path.join(repoRoot, profile.root);
  const styleDir = path.join(root, "styles");
  const styleNames = profile.styleFiles ?? fs.readdirSync(styleDir).filter((name) => name.endsWith(".css")).map((name) => `styles/${name}`);
  const problems = [];
  const styleSources = new Map();
  for (const relative of styleNames) {
    const absolute = path.join(root, relative);
    if (fs.existsSync(absolute)) styleSources.set(relative, fs.readFileSync(absolute, "utf8"));
    else problems.push(`${relative} — 找不到 ${profile.name} 的样式层文件`);
  }
  const defined = collectDefinedVariables([...styleSources.values()]);
  for (const rule of profile.cssBlockRules) {
    if (!styleSources.has(rule.file)) problems.push(`${rule.file} — 找不到 CSS 块规则 ${rule.id} 指定的文件`);
  }
  for (const [relative, source] of styleSources) {
    for (const v of checkCssBlocks(relative, source, profile.cssBlockRules)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
    if (profile.checkCssFontSizes) {
      for (const v of checkCssFontSizes(relative, source)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
    }
  }
  const cssFiles = collectFiles(root, /\.css$/);
  const keyframes = collectKeyframes(cssFiles.map((file) => fs.readFileSync(file, "utf8")));
  const loopAllowed = LOOP_ANIMATION_ALLOWLIST.get(profile.name) ?? [];
  for (const file of cssFiles) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    for (const v of checkLoopAnimations(fs.readFileSync(file, "utf8"), keyframes, loopAllowed)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
  }
  for (const file of collectFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    const source = fs.readFileSync(file, "utf8");
    for (const v of checkLoopAnimations(source, keyframes, loopAllowed)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
    for (const v of checkSource(relative, source, profile)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
    for (const m of checkTokenReferences(relative, source, defined)) problems.push(`${relative}:${m.line} ${m.match} — 未定义的 token ${m.variable}`);
    for (const v of checkUiOnly(relative, source, profile)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
    for (const v of checkLucideImports(relative, source)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
    for (const v of checkHoverOnlyVisibility(relative, source)) problems.push(`${relative}:${v.line} ${v.match} — ${v.hint}`);
  }
  const buttons = checkNativeButtons(collectNativeButtonCounts(root, profile.primitivesDir), baseline, profile.primitivesDir);
  problems.push(...buttons.errors);
  notices.push(...buttons.notices);
  const spacing = checkSpacingLiterals(collectSpacingLiteralCounts(root), spacingBaseline);
  problems.push(...spacing.errors);
  notices.push(...spacing.notices);
  return problems;
}

/**
 * 对仓库里存在的每个扫描根运行检查；根目录不存在则跳过。
 * 返回 { name, root, problems, notices }[]，problems / notices 已加上 `[name]` 前缀。web 的原生按钮基线固定为 0。
 * spacingBaselines 按扫描根名分组（见 loadSpacingLiteralBaseline）。
 */
export function runAllChecks(repo = repoRoot, desktopBaseline = loadNativeButtonBaseline(), spacingBaselines = loadSpacingLiteralBaseline()) {
  const results = [];
  for (const profile of SCAN_PROFILES) {
    const root = path.join(repo, profile.root);
    if (!fs.existsSync(root)) continue;
    const notices = [];
    const baseline = profile.name === "desktop" ? desktopBaseline : {};
    const problems = runCheck(root, baseline, notices, profile, spacingBaselines[profile.name] ?? {});
    results.push({
      name: profile.name,
      root: profile.root,
      problems: problems.map((problem) => `[${profile.name}] ${problem}`),
      notices: notices.map((notice) => `[${profile.name}] ${notice}`),
    });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--update-native-button-baseline")) {
  // 只在按钮数下降，或新增原生按钮已说明原因时运行；写回后在 diff 里核对每一行变化。
  const counts = Object.fromEntries([...collectNativeButtonCounts()].sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(NATIVE_BUTTON_BASELINE_PATH, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`已写入 ${path.relative(repoRoot, NATIVE_BUTTON_BASELINE_PATH)}：${Object.keys(counts).length} 个文件，${Object.values(counts).reduce((sum, n) => sum + n, 0)} 个原生 <button>`);
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--update-spacing-baseline")) {
  // 同上：只在数量下降，或新增像素对齐已说明原因时运行。
  const baselines = {};
  let total = 0;
  for (const profile of SCAN_PROFILES) {
    const root = path.join(repoRoot, profile.root);
    if (!fs.existsSync(root)) continue;
    const counts = Object.fromEntries([...collectSpacingLiteralCounts(root)].sort(([a], [b]) => a.localeCompare(b)));
    baselines[profile.name] = counts;
    total += Object.values(counts).reduce((sum, n) => sum + n, 0);
  }
  fs.writeFileSync(SPACING_LITERAL_BASELINE_PATH, `${JSON.stringify(baselines, null, 2)}\n`);
  console.log(`已写入 ${path.relative(repoRoot, SPACING_LITERAL_BASELINE_PATH)}：${total} 个间距任意值`);
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = runAllChecks();
  const problems = results.flatMap((result) => result.problems);
  for (const result of results) for (const notice of result.notices) console.log(`  提示：${notice}`);
  if (problems.length) {
    console.error(`frontend design token check failed (${problems.length}):`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(`前端设计 token 检查通过（${results.map((result) => `${result.name}: ${result.root}`).join("；")}）`);
  }
}
