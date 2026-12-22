import sitemap from "@astrojs/sitemap";
import { satteri } from "@astrojs/markdown-satteri";
import { docsLinks } from "./src/lib/docs-links.mjs";
import { codeLanguage } from "./src/lib/markdown/code-language.mjs";
import { proseCjkSpacing, proseStructure } from "./src/lib/markdown/prose-plugins.mjs";
import { actspacePaperTheme } from "./src/lib/markdown/shiki-theme.mjs";
import { defineConfig } from "astro/config";

const site = process.env.SITE_URL ?? "https://wakeup-jin.github.io";
const configuredBase = process.env.SITE_BASE ?? "/actspace-agent";
const base = configuredBase === "/"
  ? "/"
  : `/${configuredBase.replace(/^\/+|\/+$/g, "")}`;

export default defineConfig({
  site,
  base,
  output: "static",
  trailingSlash: "always",
  // /preview/ 下是开发时看效果用的页面，不进站点地图
  integrations: [sitemap({ filter: (page) => !page.includes('/preview/') })],
  markdown: {
    processor: satteri({
      mdastPlugins: [docsLinks({ base }), codeLanguage()],
      hastPlugins: [proseStructure(), proseCjkSpacing()],
    }),
    shikiConfig: {
      theme: actspacePaperTheme,
      wrap: false,
    },
  },
});
