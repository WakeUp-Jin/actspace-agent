import { createDocsSearch, highlightParts, searchTerms, type SearchDoc, type SearchHit } from "../lib/docs-search";

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** 文档搜索框：入口按钮没有脚本时保持隐藏；索引在第一次打开时才下载。 */
export function initializeDocsSearch(): void {
  const dialog = document.querySelector<HTMLDialogElement>("[data-docs-search]");
  const input = dialog?.querySelector<HTMLInputElement>("input");
  const results = dialog?.querySelector<HTMLElement>(".docs-search-results");
  const status = dialog?.querySelector<HTMLElement>(".docs-search-status");
  if (!dialog || !input || !results || !status) return;

  let search: ReturnType<typeof createDocsSearch> | undefined;
  let loading: Promise<void> | undefined;
  let total = 0;
  let active = -1;
  let trigger: HTMLElement | null = null;

  const options = () => [...results.querySelectorAll<HTMLAnchorElement>("a")];
  const setActive = (index: number, scroll = true) => {
    const items = options();
    active = items.length ? (index + items.length) % items.length : -1;
    for (const [position, item] of items.entries()) item.setAttribute("aria-selected", String(position === active));
    const current = items[active];
    if (current) input.setAttribute("aria-activedescendant", current.id);
    else input.removeAttribute("aria-activedescendant");
    if (scroll) current?.scrollIntoView({ block: "nearest" });
  };

  const marked = (text: string, terms: string[]) =>
    highlightParts(text, terms).map(({ text: part, hit }) => (hit ? Object.assign(document.createElement("mark"), { textContent: part }) : part));

  const option = (hit: SearchHit, index: number, terms: string[]) => {
    const link = document.createElement("a");
    link.href = hit.url;
    link.id = `docs-search-option-${index}`;
    link.setAttribute("role", "option");
    const title = document.createElement("b");
    title.append(...marked(hit.heading || hit.title, terms));
    const where = document.createElement("small");
    where.textContent = hit.heading ? `${hit.group} / ${hit.title}` : hit.group;
    const head = document.createElement("span");
    head.className = "docs-search-hit";
    head.append(title, where);
    link.append(head);
    if (hit.snippet) {
      const snippet = document.createElement("span");
      snippet.className = "docs-search-snippet";
      snippet.append(...marked(hit.snippet, terms));
      link.append(snippet);
    }
    link.addEventListener("pointermove", () => {
      if (active !== index) setActive(index, false);
    });
    return link;
  };

  const update = () => {
    const query = input.value.trim();
    const terms = searchTerms(query);
    const hits = search && terms.length ? search(query) : [];
    results.replaceChildren(...hits.map((hit, index) => option(hit, index, terms)));
    results.scrollTop = 0;
    input.setAttribute("aria-expanded", String(hits.length > 0));
    setActive(hits.length ? 0 : -1, false);
    if (!search) status.textContent = loading ? "正在加载索引…" : "";
    else if (!terms.length) status.textContent = `输入关键词，在 ${total} 篇文档里找。多个词用空格隔开。`;
    else status.textContent = hits.length ? "" : `没有找到「${query}」。换个词试试，或者从目录里找。`;
    status.hidden = !status.textContent;
  };

  const load = () => {
    loading ??= fetch(dialog.dataset.index!)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<SearchDoc[]>;
      })
      .then((docs) => {
        total = docs.length;
        search = createDocsSearch(docs);
        update();
      })
      .catch(() => {
        loading = undefined;
        status.textContent = "索引没有加载出来，请检查网络后重新打开搜索。";
        status.hidden = false;
      });
    return loading;
  };

  const open = (from: HTMLElement | null) => {
    if (dialog.open) return;
    trigger = from;
    dialog.showModal();
    document.documentElement.classList.add("media-open");
    input.select();
    void load();
    update();
  };

  document.querySelectorAll<HTMLButtonElement>("[data-docs-search-open]").forEach((button) => {
    button.hidden = false;
    button.addEventListener("click", () => open(button));
  });
  dialog.querySelector("[data-docs-search-close]")?.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    document.documentElement.classList.remove("media-open");
    trigger?.focus({ preventScroll: true });
  });
  // 结果是当前页的锚点时浏览器不会重新加载，弹窗要自己关。
  results.addEventListener("click", (event) => {
    if ((event.target as Element).closest("a")) dialog.close();
  });

  input.addEventListener("input", update);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(active + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      options()[active]?.click();
    }
  });

  document.addEventListener("keydown", (event) => {
    const shortcut = (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey && !isTyping(event.target))
      || (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey);
    if (!shortcut || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    open(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  });
}
