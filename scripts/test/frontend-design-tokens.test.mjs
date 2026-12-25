import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkCssBlocks,
  checkCssFontSizes,
  checkHoverOnlyVisibility,
  checkLoopAnimations,
  checkLucideImports,
  checkNativeButtons,
  checkSource,
  checkSpacingLiterals,
  checkTokenReferences,
  checkUiOnly,
  collectDefinedVariables,
  collectKeyframes,
  collectNativeButtonCounts,
  collectSpacingLiteralCounts,
  countNativeButtons,
  countSpacingLiterals,
  loadNativeButtonBaseline,
  loadSpacingLiteralBaseline,
  runAllChecks,
  runCheck,
  CSS_BLOCK_RULES,
  DESKTOP_PROFILE,
  WEB_PROFILE,
} from "../check-frontend-design-tokens.mjs";

const rules = (relative, source) => checkSource(relative, source).map((violation) => `${violation.rule}:${violation.match}`);

test("flags hard-coded font sizes and Tailwind default font sizes", () => {
  assert.deepEqual(rules("components/A.tsx", 'const A = "text-[13px] text-sm max-[600px]:text-xs";'), [
    "font-size-literal:text-[13px]",
    "tailwind-default-font-size:text-sm",
    "tailwind-default-font-size:max-[600px]:text-xs",
  ]);
  assert.deepEqual(rules("components/A.tsx", 'const A = "text-act-sm text-text-main text-left";'), []);
});

test("flags arbitrary line heights and off-scale font weights", () => {
  assert.deepEqual(rules("components/A.tsx", 'const A = "leading-[1.55] leading-[22px] font-bold font-light";'), [
    "line-height-literal:leading-[1.55]",
    "line-height-literal:leading-[22px]",
    "font-weight-off-scale:font-bold",
    "font-weight-off-scale:font-light",
  ]);
  assert.deepEqual(
    rules("components/A.tsx", 'const A = "leading-5.5 leading-4.5 leading-relaxed leading-none font-semibold font-medium font-normal font-mono font-boldish";'),
    [],
  );
});

test("flags px / rem font sizes in style files, except token references, em and the trajectory sheet", () => {
  const sizes = (relative, source) => checkCssFontSizes(relative, source).map((violation) => violation.match);
  assert.deepEqual(sizes("styles/a.css", ".a { font-size: 12.5px; }\n.b { font-size: 0.72rem; }"), ["font-size: 12.5px", "font-size: 0.72rem"]);
  assert.deepEqual(
    sizes("styles/a.css", ".a { font-size: var(--text-act-sm); }\n.b { font-size: 0.87em; }\n.c { font-size: var(--act-font-mono-size, 13px); }\n.d { font-size: 0; font-size: inherit; }\n/* font-size: 14px; */"),
    [],
  );
  assert.deepEqual(sizes("styles/trajectory.css", ".a { font-size: 10px; }"), []);
});

test("flags radius, z-index, duration literals and the retired cold shadow", () => {
  assert.deepEqual(
    rules("components/A.tsx", 'const A = "rounded-[7px] rounded-l-[7px] z-[90] duration-[130ms] duration-150 shadow-[0_1px_2px_rgba(31,45,61,0.04)]";'),
    [
      "radius-literal:rounded-[7px]",
      "radius-literal:rounded-l-[7px]",
      "z-index-literal:z-[90]",
      "cold-shadow:rgba(31,45,61",
      "duration-literal:duration-[130ms]",
      "duration-literal:duration-150",
    ],
  );
  assert.deepEqual(rules("components/A.tsx", 'const A = "z-[1] z-[2] z-1 z-(--act-z-modal) duration-(--motion-fast) rounded-act-group";'), []);
});

test("flags an entry animation that stays on the element after it has played", () => {
  // 不管是不是消息行；写了 [overflow-anchor:none] 也不算数，要的是播完后不留 transform。
  assert.deepEqual(rules("components/A.tsx", 'const A = "message-row animate-[rise-in_260ms_ease_both] motion-reduce:animate-none";'), [
    "entry-animation-retained:animate-[rise-in_260ms_ease_both]",
  ]);
  assert.deepEqual(rules("components/A.tsx", 'const A = "mb-2 animate-[rise-in_180ms_ease_forwards] [overflow-anchor:none]";'), [
    "entry-animation-retained:animate-[rise-in_180ms_ease_forwards]",
  ]);
  assert.deepEqual(rules("components/A.tsx", 'const A = "animate-[rise-in_both_180ms]";'), ["entry-animation-retained:animate-[rise-in_both_180ms]"]);
  // 只做透明度的 fade-in 也一样：留着就一直占一个合成层。
  assert.deepEqual(rules("components/A.tsx", 'const A = "pointer-events-auto animate-[fade-in_140ms_ease-out_both]";'), [
    "entry-animation-retained:animate-[fade-in_140ms_ease-out_both]",
  ]);
  assert.deepEqual(
    rules(
      "components/A.tsx",
      [
        'const A = "message-row animate-[rise-in_260ms_ease_backwards]";',
        'const B = "px-2 animate-[rise-in_220ms_ease]";',
        'const C = "message-row thinking-block animate-[fade-in_260ms_ease_backwards]";',
        // 别的关键帧不归这一条管。
        'const D = "animate-[annotation-pop-in_120ms_ease-out_both] animate-[fade-in-up_1s_both]";',
      ].join("\n"),
    ),
    [],
  );
});

test("flags any other animation that stays on a message row after it has played", () => {
  assert.deepEqual(rules("components/A.tsx", 'const A = "message-row note block animate-[slide-down_200ms_ease_both]";'), [
    "message-row-animation-retained:animate-[slide-down_200ms_ease_both]",
  ]);
  // 写在 message-row 前面也算。
  assert.deepEqual(rules("components/A.tsx", 'const A = "animate-[slide-down_200ms_forwards_ease] px-2 message-row";'), [
    "message-row-animation-retained:animate-[slide-down_200ms_forwards_ease]",
  ]);
  // rise-in、fade-in 归上一条，不重复报。
  assert.deepEqual(rules("components/A.tsx", 'const A = "message-row assistant-reply block animate-[fade-in_260ms_ease_both]";'), [
    "entry-animation-retained:animate-[fade-in_260ms_ease_both]",
  ]);
  assert.deepEqual(
    rules(
      "components/A.tsx",
      [
        'const A = "message-row note animate-[slide-down_200ms_ease_backwards]";',
        // 写在另一个字符串里、名字只是以 message-row 开头，都不算。
        'const B = "message-row"; const C = "animate-[slide-down_200ms_ease_both]";',
        'const D = "message-row-gap animate-[slide-down_200ms_ease_both]";',
      ].join("\n"),
    ),
    [],
  );
});

test("flags Tailwind palette colors and legacy colored focus rings", () => {
  assert.deepEqual(
    rules("components/A.tsx", 'const A = "text-red-500 hover:bg-emerald-50 border-slate-200/60 focus:border-blue-400 focus-visible:ring-sky-300";'),
    [
      "palette-color-literal:text-red-500",
      "palette-color-literal:bg-emerald-50",
      "palette-color-literal:border-slate-200",
      "palette-color-literal:border-blue-400",
      "palette-color-literal:ring-sky-300",
      "focus-ring-legacy:focus:border-blue-",
      "focus-ring-legacy:focus-visible:ring-sky-",
    ],
  );
  assert.deepEqual(
    rules("components/A.tsx", 'const A = "border-b-rose-300 divide-gray-200 ring-offset-sky-100 placeholder-slate-400";'),
    [
      "palette-color-literal:border-b-rose-300",
      "palette-color-literal:divide-gray-200",
      "palette-color-literal:ring-offset-sky-100",
      "palette-color-literal:placeholder-slate-400",
    ],
  );
  assert.deepEqual(
    rules("components/A.tsx", 'const A = "text-danger bg-operational focus-visible:ring-focus-ring focus-visible:outline-focus-ring text-red-soft bg-blue-x1";'),
    [],
  );
});

test("ignores comments and exact allowlisted literals", () => {
  assert.deepEqual(rules("components/A.tsx", '// text-[13px] 只是说明\nconst A = "text-act-sm";'), []);
  assert.deepEqual(rules("components/ContextPopup.tsx", 'const A = "rounded-[3px]";'), []);
  assert.deepEqual(rules("components/ContextPopup.tsx", 'const A = "rounded-[4px]";'), ["radius-literal:rounded-[4px]"]);
});

test("flags a template string written straight on className, and accepts cn()", () => {
  assert.deepEqual(rules("components/A.tsx", 'const a = <div className={`row ${active ? "is-active" : ""}`} />;'), ["classname-template-literal:className={`"]);
  assert.deepEqual(rules("components/A.tsx", "const a = <div className={`row`} />;"), ["classname-template-literal:className={`"]);
  // 传给子组件的 xxxClassName 也是类名；模板字符串折到下一行也算。
  assert.deepEqual(rules("components/A.tsx", "const a = <Row iconClassName={`size-4 ${tone}`} />;"), ["classname-template-literal:iconClassName={`"]);
  assert.deepEqual(rules("components/A.tsx", "const a = <div className={\n  `row ${tone}`\n} />;"), ["classname-template-literal:className={\n  `"]);

  assert.deepEqual(rules("components/A.tsx", 'const a = <div className={cn("row", active && "is-active", tone)} />;'), []);
  // 由固定文字加一个值拼成的是一个类名，写在 cn() 里面。
  assert.deepEqual(rules("components/A.tsx", 'const a = <div className={cn("row", `is-${kind}`)} />;'), []);
  assert.deepEqual(rules("components/A.tsx", 'const a = <div className="row" data-class={`x-${kind}`} title={`第 ${index} 行`} />;'), []);
  assert.deepEqual(rules("components/A.tsx", "// 原来写的是 className={`row ${tone}`}\nconst a = <div className={ROW_CLASS} />;"), []);
});

test("the web root holds className to the same rule", () => {
  assert.deepEqual(checkSource("pages/A.tsx", "const a = <div className={`row ${tone}`} />;", WEB_PROFILE).map((violation) => violation.rule), ["classname-template-literal"]);
});

test("flags strokeWidth on JSX elements unless the exact literal is allowlisted for the file", () => {
  assert.deepEqual(rules("components/A.tsx", '<Check size={14} strokeWidth={2.4} /><Info strokeWidth="1.8" /><X strokeWidth={active ? 2 : 1.5} />'), [
    "icon-stroke-width-literal:strokeWidth={2.4}",
    'icon-stroke-width-literal:strokeWidth="1.8"',
    "icon-stroke-width-literal:strokeWidth={active ? 2 : 1.5}",
  ]);
  assert.deepEqual(rules("components/A.tsx", '<Check size={14} aria-hidden="true" className="transition-[stroke-width]" />'), []);
  assert.deepEqual(rules("components/trajectory/kind-icons.tsx", '<svg strokeWidth={1} /><path strokeWidth="1.8" />'), []);
  assert.deepEqual(rules("components/trajectory/kind-icons.tsx", "<svg strokeWidth={3} />"), ["icon-stroke-width-literal:strokeWidth={3}"]);
});

const lucide = (relative, source) => checkLucideImports(relative, source).map((violation) => `${violation.match}→${violation.hint.match(/用 (\w+)/)[1]}@${violation.line}`);

test("flags lucide aliases and synonym icons in import specifiers only", () => {
  assert.deepEqual(lucide("components/A.tsx", 'import { Check, Loader2, Trash2 as Bin, type LucideIcon } from "lucide-react";'), [
    "Loader2→LoaderCircle@1",
    "Trash2→Trash@1",
  ]);
  assert.deepEqual(lucide("components/A.tsx", 'import x from "y";\nimport {\n  Terminal,\n  SquareArrowOutUpRight,\n} from "lucide-react";'), [
    "Terminal→SquareTerminal@2",
    "SquareArrowOutUpRight→ExternalLink@2",
  ]);
  assert.deepEqual(lucide("components/A.tsx", 'import { LoaderCircle, SquareTerminal, RefreshCw, RotateCcw, Columns2 } from "lucide-react";'), []);
  // 只看 lucide-react 的导入；别处的同名标识符和注释不算
  assert.deepEqual(lucide("components/A.tsx", 'import { Terminal } from "@xterm/xterm";\n// import { Loader2 } from "lucide-react";\nconst Loader2 = 1;'), []);
  assert.deepEqual(lucide("styles/a.css", 'import { Loader2 } from "lucide-react";'), []);
});

const hoverOnly = (relative, source) => checkHoverOnlyVisibility(relative, source).map((violation) => `${violation.match}@${violation.line}`);

test("flags what only a hovering mouse can see or hide", () => {
  assert.deepEqual(hoverOnly("components/A.tsx", 'const CLOSE = "opacity-0 transition-opacity group-hover:opacity-100 hover:bg-line";'), ["group-hover:opacity-100@1"]);
  // 带名字的 group、靠 display 切换的、悬停时藏起来的那一半，都算
  assert.deepEqual(hoverOnly("components/A.tsx", 'const A = "opacity-100 group-hover/row:opacity-0";\nconst B = "hidden group-hover/card:inline";\nconst C = "group-hover/card:hidden";'), [
    "group-hover/row:opacity-0@1",
    "group-hover/card:inline@2",
    "group-hover/card:hidden@3",
  ]);
  assert.match(checkHoverOnlyVisibility("components/A.tsx", 'const B = "hidden group-hover/card:inline";')[0].hint, /group-has-\[:focus-visible\]:inline.*组件规范 §8/);
});

test("accepts a hover reveal that keyboard focus triggers too, for the same utility in the same class string", () => {
  for (const focus of [
    "group-has-[:focus-visible]:opacity-100",
    "group-has-[:focus-visible]/row:opacity-100",
    "group-focus-within/row:opacity-100",
    "group-focus-visible:opacity-100",
    "focus-visible:opacity-100",
    "focus-within:opacity-100",
  ]) {
    assert.deepEqual(hoverOnly("components/A.tsx", `const A = "opacity-0 group-hover/row:opacity-100 ${focus}";`), [], focus);
  }
  assert.deepEqual(hoverOnly("components/A.tsx", 'const A = "group-hover/header:hidden group-focus-visible/header:hidden";\nconst B = "hidden group-hover/header:inline group-focus-visible/header:inline";'), []);
  // 聚焦变体管的是别的工具类，或者写在另一个字符串里，不算
  assert.deepEqual(hoverOnly("components/A.tsx", 'const A = "opacity-0 group-hover:opacity-100 group-focus-within:pointer-events-auto";'), ["group-hover:opacity-100@1"]);
  assert.deepEqual(hoverOnly("components/A.tsx", 'const A = "group-hover/row:opacity-0 group-focus-within/row:opacity-100";'), ["group-hover/row:opacity-0@1"]);
  assert.deepEqual(hoverOnly("components/A.tsx", 'const A = cn("opacity-0 group-hover:opacity-100", "focus-visible:opacity-100");'), ["group-hover:opacity-100@1"]);
});

test("leaves hover colour changes, comments and non-component files alone", () => {
  assert.deepEqual(hoverOnly("components/A.tsx", 'const A = "text-text-muted group-hover:text-text-main group-hover:bg-line group-hover:pointer-events-auto hover:opacity-100";'), []);
  assert.deepEqual(hoverOnly("components/A.tsx", '// const A = "opacity-0 group-hover:opacity-100";\n/* "group-hover:hidden" */\nconst B = 1;'), []);
  assert.deepEqual(hoverOnly("styles/a.css", '.a { content: "group-hover:opacity-100"; }'), []);
});

test("reports token classes that the style layer never defines", () => {
  const defined = collectDefinedVariables([
    "@theme inline { --text-act-sm: 13px; --radius-act-md: var(--act-radius-md); --shadow-act-popover: var(--act-shadow-popover); }",
    ":root { --act-z-modal: 150; --motion-fast: 120ms; }",
  ]);
  const missing = checkTokenReferences(
    "components/A.tsx",
    'const A = "text-act-sm text-act-huge rounded-act-md rounded-t-act-xl shadow-act-popover shadow-act-float z-(--act-z-modal) z-(--act-z-top) duration-(--motion-fast)";',
    defined,
  ).map((item) => item.variable);
  assert.deepEqual(missing, ["--text-act-huge", "--radius-act-xl", "--shadow-act-float", "--act-z-top"]);
});

const blockRules = [
  { id: "no-green", file: "styles/a.css", selector: [".run", ".run::after"], forbid: [/--green/], require: [], hint: "" },
  { id: "bounded", file: "styles/b.css", selector: ".box", forbid: [], require: [/max-height\s*:\s*\d/, /overflow-y\s*:\s*auto/], hint: "" },
];
const blocks = (relative, source) => checkCssBlocks(relative, source, blockRules).map((violation) => `${violation.rule}:${violation.match}`);

test("CSS block rules flag forbidden and missing declarations inside the exact selector", () => {
  const running = ".run { color: var(--ink); }\n.run::after { color: var(--ink); }\n@media (x) {\n  .run::after { color: var(--green); }\n}";
  assert.deepEqual(blocks("styles/a.css", running), ["no-green:--green"]);
  assert.deepEqual(blocks("styles/b.css", ".box { max-height: 4px; overflow-y: hidden; }"), ["bounded:缺少 overflow-y\\s*:\\s*auto"]);
  // require 可以由 @media 中的覆盖块满足
  assert.deepEqual(blocks("styles/b.css", ".box { max-height: 4px; }\n@media (x) {\n  .box { overflow-y: auto; }\n}"), []);
  // 规则只对自己的文件生效
  assert.deepEqual(blocks("styles/c.css", ".run { color: var(--green); }"), []);
});

test("CSS block rules do not capture variants, descendants, comments or selector lists", () => {
  const source = [
    "/* .run { color: var(--green); } */",
    ".run { color: var(--ink); }",
    ".run::after { color: var(--ink); }",
    ".run.is-done { color: var(--green); }",
    ".parent .run { color: var(--green); }",
    ".run-label { color: var(--green); }",
  ].join("\n");
  assert.deepEqual(blocks("styles/a.css", source), []);
  assert.deepEqual(blocks("styles/b.css", ".box.is-streaming { max-height: 4px; overflow-y: auto; }\n.box { max-height: 4px; overflow-y: auto; }"), []);
});

test("CSS block rules reject unbounded values and nested rules they cannot slice", () => {
  assert.deepEqual(blocks("styles/b.css", ".box { max-height: none; overflow-y: auto; }"), ["bounded:缺少 max-height\\s*:\\s*\\d"]);
  assert.deepEqual(blocks("styles/a.css", ".run { color: var(--ink); & .x { color: var(--ink); } }\n.run::after { color: var(--ink); }"), [
    "no-green:.run 块内有嵌套规则，脚本无法准确截取",
  ]);
});

test("CSS block rules report a selector that no longer exists", () => {
  assert.deepEqual(blocks("styles/a.css", ".run { color: var(--ink); }"), ["no-green:找不到选择器 .run::after"]);
  assert.deepEqual(blocks("styles/b.css", ".box.is-streaming { max-height: 4px; overflow-y: auto; }"), ["bounded:找不到选择器 .box"]);
});

test("flags a fade that stays on streaming markdown blocks after it has played", () => {
  const fade = (source) => checkCssBlocks("styles/markdown.css", source, CSS_BLOCK_RULES).map((violation) => `${violation.rule}:${violation.match}`);
  const sheet = (fill) => [
    ".markdown-prose {",
    `  &[data-streaming="true"] > * { animation: md-enter-fade 420ms ease-out ${fill}; }`,
    "}",
    "@media (prefers-reduced-motion: reduce) {",
    "  .markdown-prose {",
    '    &[data-streaming="true"] > * { animation: none; }',
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(fade(sheet("both")), ["markdown-stream-fade-retained:both"]);
  assert.deepEqual(fade(sheet("forwards")), ["markdown-stream-fade-retained:forwards"]);
  assert.deepEqual(fade(sheet("backwards")), []);
});

const uiOnly = (relative, source) => checkUiOnly(relative, source).map((violation) => `${violation.rule}:${violation.match}`);

test("createPortal is only allowed in components/ui/", () => {
  const source = 'import { createPortal } from "react-dom";\nexport const A = () => createPortal(<div />, document.body);';
  assert.deepEqual(uiOnly("components/settings/A.tsx", source), [
    "create-portal-outside-ui:createPortal",
    "create-portal-outside-ui:createPortal",
  ]);
  assert.deepEqual(uiOnly("components/ui/Popover.tsx", source), []);
  assert.deepEqual(uiOnly("components/A.tsx", "// 以前在这里 createPortal，现在用 ui/Popover\nconst A = 1;"), []);
  assert.deepEqual(uiOnly("components/A.tsx", "const createPortalLike = 1;"), []);
});

test('role="dialog" is only allowed in components/ui/, with exact file exceptions', () => {
  assert.deepEqual(uiOnly("components/A.tsx", '<div role="dialog" aria-label="x" />'), ['role-dialog-outside-ui:role="dialog"']);
  assert.deepEqual(uiOnly("components/A.tsx", "<div role={'dialog'} />"), ["role-dialog-outside-ui:role={'dialog'"]);
  assert.deepEqual(uiOnly("components/A.tsx", 'const props = { role: "dialog" };'), ['role-dialog-outside-ui:role: "dialog"']);
  assert.deepEqual(uiOnly("components/A.tsx", '<div role="alertdialog" /><div role="dialogue" />'), []);
  assert.deepEqual(uiOnly("components/ui/Dialog.tsx", '<div role="dialog" />'), []);
  assert.deepEqual(uiOnly("components/composer/ResponseAnnotationPill.tsx", '<div role="dialog" />'), []);
  // 例外只放过登记的规则
  assert.deepEqual(uiOnly("components/composer/ResponseAnnotationPill.tsx", "createPortal(x, y)"), ["create-portal-outside-ui:createPortal"]);
});

test("native checkboxes and role=\"switch\" are only allowed in components/ui/", () => {
  assert.deepEqual(uiOnly("components/right-panel/A.tsx", '<input type="checkbox" checked={on} />'), ['native-checkbox-outside-ui:type="checkbox"']);
  assert.deepEqual(uiOnly("components/A.tsx", "<input type={'checkbox'} />"), ["native-checkbox-outside-ui:type={'checkbox'"]);
  assert.deepEqual(uiOnly("components/A.ts", 'const input = document.createElement("input");\ninput.type = "checkbox";'), ['native-checkbox-outside-ui:type = "checkbox"']);
  assert.deepEqual(uiOnly("components/A.tsx", '<button role="switch" aria-checked={on} />'), ['role-switch-outside-ui:role="switch"']);
  assert.deepEqual(uiOnly("components/A.tsx", 'const props = { role: "switch" };'), ['role-switch-outside-ui:role: "switch"']);
  // 整块可点的勾选行、菜单里的勾选项、数据里的字段类型和比较，都不是这两条要拦的。
  assert.deepEqual(uiOnly("components/A.tsx", '<button role="checkbox" aria-checked={on} /><div role="menuitemcheckbox" /><div role="switcher" />'), []);
  assert.deepEqual(uiOnly("components/A.tsx", 'const field = { type: "checkbox" };\nif (field.type === "checkbox") run();\n<Field inputType="checkbox" data-type="checkbox" />'), []);
  assert.deepEqual(uiOnly("components/A.tsx", '// 以前这里是 <input type="checkbox">\nconst a = 1;'), []);
  assert.deepEqual(uiOnly("components/ui/Checkbox.tsx", '<input type="checkbox" />'), []);
  assert.deepEqual(uiOnly("components/ui/Switch.tsx", '<button role="switch" />'), []);
  // web 端的基础组件目录是 ui/，提示里的路径跟着换。
  assert.deepEqual(checkUiOnly("ui/Checkbox.tsx", '<input type="checkbox" />', WEB_PROFILE), []);
  assert.match(checkUiOnly("pages/A.tsx", '<input type="checkbox" />', WEB_PROFILE)[0].hint, /^复选框用 ui\/Checkbox/);
});

test("native buttons are counted per .tsx file outside components/ui/", () => {
  assert.equal(countNativeButtons("components/A.tsx", '<button type="button" />\n<button\n  type="submit"\n/>\n<buttons /><button-group />'), 2);
  assert.equal(countNativeButtons("components/A.tsx", "// <button> 以前在这里\n/* <button> */\nconst a = 1;"), 0);
  assert.equal(countNativeButtons("components/ui/Button.tsx", "<button />"), 0);
  assert.equal(countNativeButtons("components/a.ts", 'const html = "<button>";'), 0);
});

test("native buttons above the baseline fail, below it only suggest tightening", () => {
  const baseline = { "components/A.tsx": 2, "components/B.tsx": 3, "components/Gone.tsx": 1 };
  const result = checkNativeButtons(new Map([["components/A.tsx", 3], ["components/B.tsx", 1], ["components/New.tsx", 1]]), baseline);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /^components\/A\.tsx 有 3 个原生 <button>，基线是 2/);
  assert.match(result.errors[1], /^components\/New\.tsx 有 1 个原生 <button>，基线是 0/);
  assert.equal(result.notices.length, 2);
  assert.match(result.notices[0], /^components\/B\.tsx 原生 <button> 从 3 降到 1/);
  assert.match(result.notices[1], /^components\/Gone\.tsx 已不存在/);
  assert.deepEqual(checkNativeButtons(new Map([["components/A.tsx", 2]]), { "components/A.tsx": 2 }), { errors: [], notices: [] });
});

test("spacing literals count margin / padding / gap / inset arbitrary px values, not sizes or tokens", () => {
  assert.equal(
    countSpacingLiterals("components/A.tsx", 'const A = "p-[7px] py-[5px] gap-[3px] gap-x-[9px] space-y-[2px] inset-x-[1px] top-[-4px] -ml-[9px] pl-[31px]";'),
    9,
  );
  assert.equal(countSpacingLiterals("components/A.tsx", 'const A = "w-[7px] h-[18px] min-w-[120px] max-w-[320px] size-[22px] leading-[18px] p-2 gap-1.5 px-[0.5em] mt-[var(--x)] top-[50%]";'), 0);
  assert.equal(countSpacingLiterals("components/A.tsx", "// p-[7px] 以前在这里\n/* gap-[3px] */\nconst a = 1;"), 0);
  assert.equal(countSpacingLiterals("styles/a.css", ".a { padding: 7px; } /* p-[7px] */"), 0);
  assert.equal(countSpacingLiterals("components/a.ts", 'const cls = "py-[7px]";'), 1);
});

test("spacing literals above the baseline fail, below it only suggest tightening", () => {
  const result = checkSpacingLiterals(new Map([["components/A.tsx", 3], ["components/B.tsx", 1], ["components/New.tsx", 1]]), {
    "components/A.tsx": 2,
    "components/B.tsx": 3,
    "components/Gone.tsx": 1,
  });
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /^components\/A\.tsx 有 3 个间距任意值（p-\[7px\] \/ gap-\[3px\] 这类），基线是 2 — 间距用 Tailwind 刻度/);
  assert.match(result.errors[1], /^components\/New\.tsx 有 1 个间距任意值.*基线是 0/);
  assert.equal(result.notices.length, 2);
  assert.match(result.notices[0], /^components\/B\.tsx 间距任意值.* 从 3 降到 1/);
  assert.match(result.notices[1], /^components\/Gone\.tsx 已不存在/);
  assert.deepEqual(checkSpacingLiterals(new Map([["components/A.tsx", 2]]), { "components/A.tsx": 2 }), { errors: [], notices: [] });
});

test("spacing baseline file has one group per scan profile and matches the tree exactly", () => {
  const baseline = loadSpacingLiteralBaseline();
  assert.deepEqual(Object.keys(baseline).sort(), ["desktop", "web"]);
  for (const profile of [DESKTOP_PROFILE, WEB_PROFILE]) {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..", profile.root);
    assert.deepEqual(Object.fromEntries(collectSpacingLiteralCounts(root)), baseline[profile.name], `${profile.name} 基线与代码不一致，跑 --update-spacing-baseline 并核对 diff`);
  }
});

test("runCheck reports a portal, a dialog and an extra native button in a renderer tree", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "frontend-tokens-"));
  try {
    fs.mkdirSync(path.join(root, "styles"));
    fs.writeFileSync(path.join(root, "styles/base.css"), ".tool-log-text-running { color: red; }\n.tool-log-shimmer { display: none; }\n.tool-log-shimmer::after { color: red; }\n");
    fs.writeFileSync(path.join(root, "styles/diff.css"), ".file-diff-content { max-height: 4px; overflow-y: auto; overflow-x: auto; }\n");
    fs.writeFileSync(path.join(root, "styles/markdown.css"), '.markdown-prose {\n  &[data-streaming="true"] > * { animation: md-enter-fade 420ms ease-out backwards; }\n}\n');
    fs.mkdirSync(path.join(root, "components/ui"), { recursive: true });
    fs.writeFileSync(path.join(root, "components/ui/Dialog.tsx"), 'createPortal(<div role="dialog"><button /></div>, document.body);');
    fs.writeFileSync(path.join(root, "components/Panel.tsx"), '<div role="dialog" className="py-[7px] gap-[3px]"><button /><button /></div>;');
    fs.writeFileSync(path.join(root, "components/Row.tsx"), '<div className="pl-[31px]" />;');
    fs.mkdirSync(path.join(root, "test"));
    fs.writeFileSync(path.join(root, "test/Panel.test.tsx"), "createPortal(<button className=\"p-[7px]\" />, document.body);");
    const notices = [];
    const problems = runCheck(root, { "components/Panel.tsx": 1 }, notices, DESKTOP_PROFILE, { "components/Panel.tsx": 1, "components/Row.tsx": 2 });
    assert.deepEqual(problems.map((problem) => problem.split(" ")[0]), ["components/Panel.tsx:1", "components/Panel.tsx", "components/Panel.tsx"]);
    assert.match(problems[0], /role="dialog"/);
    assert.match(problems[1], /有 2 个原生 <button>，基线是 1/);
    assert.match(problems[2], /有 2 个间距任意值.*基线是 1/);
    assert.deepEqual(notices.map((notice) => notice.split(" ")[0]), ["components/Row.tsx"]);
    assert.match(notices[0], /从 2 降到 1/);
    assert.deepEqual([...collectNativeButtonCounts(root)], [["components/Panel.tsx", 2]]);
    assert.deepEqual([...collectSpacingLiteralCounts(root)], [["components/Panel.tsx", 2], ["components/Row.tsx", 1]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the current renderer passes the check and matches the native button baseline exactly", () => {
  const notices = [];
  assert.deepEqual(runCheck(undefined, loadNativeButtonBaseline(), notices), []);
  assert.deepEqual(notices, []);
});

// ---- 循环动画（front-动画规范 §2） ----

const loopProblems = (css, source = css, allowed = []) => checkLoopAnimations(source, collectKeyframes([css]), allowed).map((violation) => violation.match);

test("loop animations that repaint every frame fail: gradient angle, background, shadow, size", () => {
  // 第一条就是 Space 头像光环原来的写法。
  const bad = {
    ring: "--act-space-ring-angle: 360deg",
    shimmer: "background-position: 0 0",
    glow: "box-shadow: 0 0 8px red",
    grow: "transform: none; width: 100%",
    blur: "filter: blur(4px)",
  };
  for (const [name, body] of Object.entries(bad)) {
    assert.deepEqual(loopProblems(`.a::after { animation: ${name} var(--t) linear infinite; }\n@keyframes ${name} { to { ${body}; } }`), [name]);
  }
});

test("loop animations that only move the painted layer pass, and one-shot animations are not limited", () => {
  assert.deepEqual(loopProblems(".a { animation: spin-it 2s linear infinite, blink 1s steps(2, end) infinite; }\n@keyframes spin-it { to { transform: rotate(360deg); } }\n@keyframes blink { 0%, 60% { opacity: 1; } 50% { opacity: 0; scale: 0.9; } }"), []);
  assert.deepEqual(loopProblems(".a { animation: flash 1.4s ease-out; }\n@keyframes flash { from { background: red; } }"), []);
});

test("loop animations are found in comma lists, split declarations and Tailwind classes; unknown keyframes fail", () => {
  const css = "@keyframes ok { to { opacity: 0; } }\n@keyframes bad { to { background: red; } }";
  assert.deepEqual(loopProblems(css, ".a { animation: ok 1s cubic-bezier(0, 0, 1, 1) infinite, bad 1s infinite; }"), ["bad"]);
  assert.deepEqual(loopProblems(css, ".a { animation: bad 1s; animation-iteration-count: infinite; }"), ["bad"]);
  assert.deepEqual(loopProblems(css, ".a { animation-name: bad; }"), ["bad"]);
  assert.deepEqual(loopProblems(css, 'const A = "animate-[bad_1s_linear_infinite] animate-[ok_1s_infinite] animate-spin";'), ["bad"]);
  assert.deepEqual(loopProblems(css, ".a { animation: missing 1s infinite; }"), ["missing 1s infinite"]);
  assert.deepEqual(loopProblems(css, ".a { animation: bad 1s infinite; }", ["bad"]), []);
});

// ---- apps/web 扫描根 ----

const TEXT_BACKDROPS = new Set(["bg", "surface", "surface-subtle", "surface-raised", "sidebar", "selected", "sidebar-selected", "hover-overlay"]);
const lightTokens = ["bg", "surface", "surface-subtle", "surface-raised", "sidebar", "selected", "sidebar-selected", "hover-overlay", "border", "border-strong", "meter-track", "toggle-off", "text", "text-muted", "text-faint", "text-subtle", "action", "action-hover", "on-action", "operational", "operational-hover", "operational-soft", "on-operational", "info", "info-hover", "info-soft", "on-info", "warning", "warning-soft", "on-warning", "danger", "danger-hover", "danger-soft", "on-danger", "on-danger-solid", "success", "success-soft", "on-success", "accent", "accent-hover", "on-accent", "toggle-on", "link", "focus-ring", "operational-focus-ring", "selection"]
  // 文字垫在上面的底色给白色，其余给深色：check:frontend-theme 要查文字层级在这些底色上的对比度。
  .map((name) => `--act-color-${name}: ${TEXT_BACKDROPS.has(name) ? "#ffffff" : "#112233"};`)
  .join(" ");

function makeWebRepo(files) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "frontend-web-"));
  const src = path.join(repo, "apps/web/src");
  fs.mkdirSync(path.join(src, "styles"), { recursive: true });
  fs.writeFileSync(path.join(src, "styles/tailwind.css"), "@theme inline { --text-act-base: 15px; --text-act-head: 18px; --text-act-sm: 13px; --radius-act-md: 8px; }\n");
  fs.writeFileSync(
    path.join(src, "styles/tokens.css"),
    `:root { ${lightTokens} --web-glass: rgba(255,255,255,.72); }\n@media (prefers-color-scheme: dark) { :root { ${lightTokens} --web-glass: rgba(36,37,34,.72); } }\n`,
  );
  fs.writeFileSync(path.join(src, "styles/base.css"), "html { color-scheme: light; }\n@media (prefers-color-scheme: dark) { :root { color-scheme: dark; } }\n");
  for (const [relative, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, relative)), { recursive: true });
    fs.writeFileSync(path.join(src, relative), source);
  }
  return repo;
}

const webProblems = (files) => {
  const repo = makeWebRepo(files);
  try {
    return runAllChecks(repo, {}).flatMap((result) => result.problems);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
};

test("web root and desktop tokens both define text-act-base / text-act-head; unknown tiers still fail", () => {
  assert.deepEqual(webProblems({ "pages/A.tsx": 'export const A = () => <p className="text-act-base text-act-head text-act-sm" />;' }), []);
  const desktopDefined = collectDefinedVariables([fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../apps/desktop/src/renderer/styles/tailwind.css"), "utf8")]);
  assert.deepEqual(checkTokenReferences("a.tsx", 'x="text-act-base text-act-head text-act-huge"', desktopDefined).map((item) => item.variable), ["--text-act-huge"]);
});

test("web root: hard-coded font sizes and undefined tokens fail", () => {
  const problems = webProblems({ "pages/A.tsx": 'export const A = () => <p className="text-[13px] text-act-huge" />;' });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[web\] pages\/A\.tsx:1 text-\[13px\]/);
  assert.match(problems[1], /未定义的 token --text-act-huge/);
});

test("web root: native <button>, createPortal and role=dialog are only allowed in ui/", () => {
  const problems = webProblems({
    "pages/A.tsx": 'createPortal(<div role="dialog"><button /></div>, document.body);',
    "ui/Button.tsx": 'export const Button = () => <button type="button" />;',
    "ui/Sheet.tsx": 'createPortal(<div role="dialog" />, document.body);',
    "test/A.test.tsx": "<button />;",
  });
  assert.equal(problems.length, 3);
  assert.ok(problems.some((problem) => /pages\/A\.tsx:1 createPortal — .*apps\/web|pages\/A\.tsx:1 createPortal — 弹层用 ui\//.test(problem)));
  assert.ok(problems.some((problem) => /role="dialog" — .*ui\//.test(problem)));
  assert.ok(problems.some((problem) => /^\[web\] pages\/A\.tsx 有 1 个原生 <button>，基线是 0 — 用 ui\/ 的 Button/.test(problem)));
});

test("web root: spacing literals are checked against the web group of the baseline", () => {
  const files = { "pages/A.tsx": 'export const A = () => <p className="mt-[7px] gap-[3px]" />;' };
  const repo = makeWebRepo(files);
  try {
    const failing = runAllChecks(repo, {}, { desktop: { "pages/A.tsx": 5 }, web: { "pages/A.tsx": 1 } }).flatMap((result) => result.problems);
    assert.equal(failing.length, 1);
    assert.match(failing[0], /^\[web\] pages\/A\.tsx 有 2 个间距任意值.*基线是 1/);
    assert.deepEqual(runAllChecks(repo, {}, { web: { "pages/A.tsx": 2 } }).flatMap((result) => result.problems), []);
    assert.equal(webProblems(files).length, 1);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("web root: lucide aliases and strokeWidth fail with no allowlist", () => {
  const problems = webProblems({ "pages/A.tsx": 'import { Loader2 } from "lucide-react";\nexport const A = () => <Loader2 size={14} strokeWidth={2.2} />;' });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^\[web\] pages\/A\.tsx:2 strokeWidth=\{2\.2\} — lucide 图标不传 strokeWidth/);
  assert.match(problems[1], /^\[web\] pages\/A\.tsx:1 Loader2 — lucide 图标用 LoaderCircle/);
});

test("web root is skipped when apps/web/src does not exist", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "frontend-noweb-"));
  try {
    assert.deepEqual(runAllChecks(repo, {}), []);
    assert.equal(WEB_PROFILE.root, "apps/web/src");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

function runThemeCheck(files) {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "../check-frontend-theme-colors.mjs");
  const repo = makeWebRepo(files);
  try {
    return spawnSync(process.execPath, [script], { env: { ...process.env, FRONTEND_CHECK_REPO_ROOT: repo }, encoding: "utf8" });
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

test("theme check script scans apps/web/src and flags raw color utilities", () => {
  const ok = runThemeCheck({ "pages/A.tsx": 'x = "bg-surface text-text-main";' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /web/);
  const bad = runThemeCheck({ "pages/A.tsx": 'x = "bg-white text-[#fff]";' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /\[web\] pages\/A\.tsx contains non-theme-aware color utility bg-white/);
});

test("theme check script requires base.css to declare color-scheme for every theme branch", () => {
  const light = "html { color-scheme: light; }\n";
  const byAttribute = runThemeCheck({ "styles/base.css": `${light}:root[data-theme="dark"] { color-scheme: dark; }\n` });
  assert.equal(byAttribute.status, 0, byAttribute.stderr);

  const noDark = runThemeCheck({ "styles/base.css": light });
  assert.notEqual(noDark.status, 0);
  assert.match(noDark.stderr, /\[web\] styles\/base\.css does not declare color-scheme: dark for the dark theme/);
  assert.doesNotMatch(noDark.stderr, /for the light theme/);

  // 注释掉的声明、写在别的选择器里的 dark 都不算。
  const commented = runThemeCheck({ "styles/base.css": `${light}/* @media (prefers-color-scheme: dark) { :root { color-scheme: dark; } } */\n.panel { color-scheme: dark; }\n` });
  assert.match(commented.stderr, /does not declare color-scheme: dark for the dark theme/);

  const noLight = runThemeCheck({ "styles/base.css": "@media (prefers-color-scheme: dark) { :root { color-scheme: dark; } }\n" });
  assert.match(noLight.stderr, /\[web\] styles\/base\.css does not declare color-scheme: light for the light theme/);
});

/** 三个主题分支都有的 tokens.css；每个分支可以单独换掉几个 token 的值，`extra` 是追加到各分支末尾的声明。 */
function themedTokens({ light = {}, dark = {}, system = {} } = {}, extra = {}) {
  const block = (overrides, more = "") => `${lightTokens.replace(/--act-color-([a-z-]+): [^;]+;/g, (declaration, name) => (name in overrides ? `--act-color-${name}: ${overrides[name]};` : declaration))} ${more}`;
  return `:root { ${block(light, extra.light)} }\n:root[data-theme="dark"] { ${block(dark, extra.dark)} }\n@media (prefers-color-scheme: dark) { :root[data-theme="system"] { ${block(system, extra.system)} } }\n`;
}
const themeProblems = (branches, extra) => runThemeCheck({ "styles/tokens.css": themedTokens(branches, extra) }).stderr.split("\n").filter(Boolean).map((line) => line.replace("frontend theme check failed: [web] ", ""));

test("theme check script holds each text tier to its contrast floor on every backdrop", () => {
  // 白底上：#767676 是 4.54，#777777 是 4.47；#949494 是 3.03，#959595 是 2.99。
  assert.deepEqual(themeProblems({ light: { "text-muted": "#767676", "text-faint": "#767676", "text-subtle": "#949494" } }), []);

  const faint = themeProblems({ light: { "text-faint": "#777777" } });
  assert.equal(faint.length, TEXT_BACKDROPS.size);
  assert.ok(faint.includes("light --act-color-text-faint #777777 on --act-color-surface #ffffff is 4.47:1 (< 4.5)"), faint.join("\n"));
  assert.deepEqual(themeProblems({ light: { "text-muted": "#777777" } }).length, TEXT_BACKDROPS.size);
  assert.deepEqual(themeProblems({ light: { text: "#777777" } }).length, TEXT_BACKDROPS.size);

  // subtle 只做装饰，门槛是 3：4.47 过得了，2.99 过不了。
  assert.deepEqual(themeProblems({ light: { "text-subtle": "#777777" } }), []);
  assert.ok(themeProblems({ light: { "text-subtle": "#959595" } }).includes("light --act-color-text-subtle #959595 on --act-color-bg #ffffff is 2.99:1 (< 3)"));

  // 只有一种底色变深时，只报这一格。
  assert.deepEqual(themeProblems({ light: { "text-faint": "#767676", "hover-overlay": "#eeeeee" } }), [
    "light --act-color-text-faint #767676 on --act-color-hover-overlay #eeeeee is 3.91:1 (< 4.5)",
  ]);
});

test("theme check script checks text contrast in the dark and the follow-system branches too", () => {
  assert.deepEqual(themeProblems({ dark: { "text-faint": "#767676", selected: "#eeeeee" } }), [
    "dark --act-color-text-faint #767676 on --act-color-selected #eeeeee is 3.91:1 (< 4.5)",
  ]);
  assert.deepEqual(themeProblems({ system: { "text-faint": "#767676", "surface-raised": "#eeeeee" } }), [
    "system-dark --act-color-text-faint #767676 on --act-color-surface-raised #eeeeee is 3.91:1 (< 4.5)",
  ]);

  // 暗色只写在媒体查询里的写法（没有 data-theme 分支）也查。
  const mediaOnly = `:root { ${lightTokens} }\n@media (prefers-color-scheme: dark) { :root { ${lightTokens.replace("--act-color-text-faint: #112233;", "--act-color-text-faint: #777777;")} } }\n`;
  const problems = runThemeCheck({ "styles/tokens.css": mediaOnly }).stderr;
  assert.match(problems, /\[web\] system-dark --act-color-text-faint #777777 on --act-color-bg #ffffff is 4\.47:1/);
  assert.doesNotMatch(problems, /\[web\] light /);
});

test("theme check script follows var() between tokens and refuses a color it cannot compare", () => {
  assert.deepEqual(themeProblems({ light: { "text-faint": "#767676", selected: "#eeeeee", "sidebar-selected": "var(--act-color-selected)" } }), [
    "light --act-color-text-faint #767676 on --act-color-selected #eeeeee is 3.91:1 (< 4.5)",
    "light --act-color-text-faint #767676 on --act-color-sidebar-selected #eeeeee is 3.91:1 (< 4.5)",
  ]);
  assert.deepEqual(themeProblems({ light: { "text-faint": "rgb(119 119 119)", "hover-overlay": "rgb(0 0 0 / 0.05)" } }), [
    "text contrast check cannot resolve light --act-color-hover-overlay to a hex color",
    "text contrast check cannot resolve light --act-color-text-faint to a hex color",
  ]);
});

// 一个类别的三个 token 加时间轴的两种底，写法同桌面 tokens.css：只写在浅色分支，靠 color-mix 从图表色和系统色派生。
const categoryTokens = ({ text = 64, selection = 6 } = {}) =>
  [
    "--act-trajectory-user: var(--act-chart-series-1);",
    "--act-trajectory-user-soft: color-mix(in srgb, var(--act-trajectory-user) 14%, var(--act-color-surface));",
    `--act-trajectory-on-user: color-mix(in srgb, var(--act-trajectory-user) ${text}%, var(--act-color-text));`,
    "--act-trajectory-timeline: var(--act-color-surface-raised);",
    `--act-trajectory-timeline-selection: color-mix(in srgb, var(--act-color-text) ${selection}%, var(--act-trajectory-timeline));`,
  ].join(" ");
const series = (hex) => `--act-chart-series-1: ${hex};`;

test("theme check script recomputes category colors in every theme branch from the one light definition", () => {
  const blue = series("#3978b8");
  assert.deepEqual(themeProblems({}, { light: `${blue} ${categoryTokens()}`, dark: blue, system: blue }), []);

  // 深色分支只换了图表色：类别色的写法还是浅色块那一份，按深色的取值重算后，字和色块都不够。
  assert.deepEqual(themeProblems({}, { light: `${blue} ${categoryTokens()}`, dark: series("#8fb4d8"), system: blue }), [
    "dark --act-trajectory-on-user #627f9d on --act-trajectory-user-soft #eff5fa is 3.79:1 (< 4.5)",
    "dark --act-trajectory-on-user #627f9d on --act-color-surface #ffffff is 4.16:1 (< 4.5)",
    "dark --act-trajectory-user #8fb4d8 on --act-trajectory-timeline #ffffff is 2.16:1 (< 3)",
    "dark --act-trajectory-user #8fb4d8 on --act-trajectory-timeline-selection #f1f2f3 is 1.93:1 (< 3)",
  ]);

  // 分支里换了系统色也一样：跟随系统的分支把文字色调浅，on- 跟着变浅。
  assert.deepEqual(themeProblems({ system: { text: "#8a8a8a" } }, { light: `${blue} ${categoryTokens()}`, dark: blue, system: blue }).filter((line) => line.includes("trajectory")), [
    "system-dark --act-trajectory-on-user #567ea7 on --act-trajectory-user-soft #e3ecf5 is 3.56:1 (< 4.5)",
    "system-dark --act-trajectory-on-user #567ea7 on --act-color-surface #ffffff is 4.25:1 (< 4.5)",
  ]);
});

test("theme check script holds category fills and the danger fill to 3:1 on every timeline backdrop", () => {
  const blue = series("#3978b8");
  // 选区的底调深到 30%：蓝色色块在它上面只剩 2.43；出错的色块（danger）也垫在这些底上。
  assert.deepEqual(themeProblems({}, { light: `${blue} ${categoryTokens({ selection: 30 })}`, dark: blue, system: blue }), [
    "light --act-trajectory-user #3978b8 on --act-trajectory-timeline-selection #b8bdc2 is 2.43:1 (< 3)",
    "dark --act-trajectory-user #3978b8 on --act-trajectory-timeline-selection #b8bdc2 is 2.43:1 (< 3)",
    "system-dark --act-trajectory-user #3978b8 on --act-trajectory-timeline-selection #b8bdc2 is 2.43:1 (< 3)",
  ]);
  assert.deepEqual(themeProblems({ dark: { danger: "#b0b0b0" } }, { light: `${blue} ${categoryTokens()}`, dark: blue, system: blue }), [
    "dark --act-color-danger #b0b0b0 on --act-trajectory-timeline #ffffff is 2.16:1 (< 3)",
    "dark --act-color-danger #b0b0b0 on --act-trajectory-timeline-selection #f1f2f3 is 1.93:1 (< 3)",
  ]);

  // 算不出来的写法、没有时间轴底色可比：都报，不当作通过。
  assert.deepEqual(themeProblems({}, { light: `${blue} ${categoryTokens().replace("14%, var(--act-color-surface)", "14%, transparent")}` }).slice(0, 1), [
    "category color check cannot resolve light --act-trajectory-user-soft to a hex color",
  ]);
  assert.deepEqual(themeProblems({}, { light: `${blue} ${categoryTokens().replace(/--act-trajectory-timeline[^;]*;/g, "")}`, dark: blue, system: blue }), [
    "--act-trajectory-timeline is not defined; category fills have no backdrop to be checked against",
    "--act-trajectory-timeline is not defined; category fills have no backdrop to be checked against",
    "--act-trajectory-timeline is not defined; category fills have no backdrop to be checked against",
  ]);
});

test("theme check script flags var(--act-*) references that nothing defines", () => {
  const problems = (files) => runThemeCheck(files).stderr.split("\n").filter(Boolean).map((line) => line.replace("frontend theme check failed: [web] ", ""));
  assert.deepEqual(
    problems({
      "styles/a.css": ".a { color: var(--act-color-gone); border-color: var( --act-color-gone ); background: var(--act-color-gone, #fff); }\n/* var(--act-color-commented) */\n",
      "pages/A.tsx": 'x = "bg-[var(--act-color-renamed)] text-[var(--act-color-text)]";',
    }),
    ["pages/A.tsx references undefined --act-color-renamed", "styles/a.css references undefined --act-color-gone"],
  );

  // 定义不必在 tokens.css：别的样式表里的声明、组件按名字写进行内样式的都算。
  assert.deepEqual(
    problems({
      "styles/a.css": ".a { --act-local-gap: 4px; width: var(--act-row-progress); gap: var(--act-local-gap); }\n",
      "pages/A.tsx": 'export const A = () => <i style={{ "--act-row-progress": "40%" }} />;',
    }),
    [],
  );
});

test("theme check script rejects placeholders colored with text-subtle", () => {
  const ok = runThemeCheck({
    "pages/A.tsx": 'x = "text-text-subtle placeholder:text-text-faint";',
    "styles/a.css": ".a::placeholder { color: var(--act-color-text-faint); }\n.b { color: var(--act-color-text-subtle); }\n",
  });
  assert.equal(ok.status, 0, ok.stderr);

  const bad = runThemeCheck({
    "pages/A.tsx": 'x = "placeholder:text-text-subtle";',
    "styles/a.css": ".a::placeholder { color: var(--act-color-text-subtle); }\n",
  });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /\[web\] pages\/A\.tsx colors a placeholder with text-subtle; placeholders use text-faint/);
  assert.match(bad.stderr, /\[web\] styles\/a\.css colors a placeholder with text-subtle; placeholders use text-faint/);
});
