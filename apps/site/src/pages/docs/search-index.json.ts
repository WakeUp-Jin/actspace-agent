import type { APIRoute } from "astro";
import { render } from "astro:content";
import { docsGroups, docsHref, getPublicDocs } from "../../lib/docs-navigation";
import { splitSections, type SearchDoc } from "../../lib/docs-search";
import { sitePath } from "../../lib/site-path";

export const GET: APIRoute = async () => {
  const docs = await getPublicDocs();
  const index: SearchDoc[] = await Promise.all(
    docs.map(async (entry) => {
      const { headings } = await render(entry);
      return {
        title: entry.data.title,
        group: docsGroups.find((group) => group.id === entry.data.group)?.label ?? "",
        description: entry.data.description,
        url: sitePath(docsHref(entry)),
        sections: splitSections(entry.body ?? "", headings),
      };
    }),
  );
  return new Response(JSON.stringify(index), { headers: { "Content-Type": "application/json; charset=utf-8" } });
};
