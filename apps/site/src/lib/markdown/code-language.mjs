// 代码围栏上的语言名统一成 Shiki 认识的写法：作者写的 ```TypeScript、```Go 大小写不对会整块掉成没有高亮的纯文本。

const ALIASES = { plain: "text" };

/** @param {string} lang */
export function normalizeCodeLanguage(lang) {
  const lower = lang.toLowerCase();
  return ALIASES[lower] ?? lower;
}

/** @returns {NonNullable<import('@astrojs/markdown-satteri').SatteriProcessorOptions['mdastPlugins']>[number]} */
export function codeLanguage() {
  return {
    name: "site-code-language",
    code(node, ctx) {
      if (!node.lang) return;
      const lang = normalizeCodeLanguage(node.lang);
      if (lang !== node.lang) ctx.setProperty(node, "lang", lang);
    },
  };
}
