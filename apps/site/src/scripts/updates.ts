// 更新日志页的交互（pages/updates/index.astro）：单次发布展开收起、「展开明细 / 收起明细」、分类筛选、跳到某次发布、节奏线悬停提示。
export function initializeUpdates(): void {
  const page = document.querySelector<HTMLElement>(".updates-page")!;

  // 每次发布默认只露标题和条数（最新一次展开）。「展开明细 / 收起明细」管所有发布，不动月份的折叠。
  const details = [...document.querySelectorAll<HTMLDetailsElement>("[data-release] > details")];
  const expandAll = document.querySelector<HTMLButtonElement>("[data-expand-all]")!;
  const shown = () => details.filter((item) => !item.closest<HTMLElement>("[data-release]")!.hidden);
  const syncExpandAll = () => {
    const allOpen = shown().every((item) => item.open);
    expandAll.textContent = allOpen ? "收起明细" : "展开明细";
    expandAll.setAttribute("aria-expanded", String(allOpen));
  };
  // 选了分类时条目已经少了很多，直接全部展开；回到「全部」恢复选分类之前的样子。
  let beforeFilter: boolean[] | undefined;
  expandAll.hidden = false;
  expandAll.addEventListener("click", () => {
    const open = !shown().every((item) => item.open);
    details.forEach((item) => { item.open = open; });
    beforeFilter = undefined;
    syncExpandAll();
  });
  page.addEventListener("toggle", syncExpandAll, true);

  // 分类筛选：只留对应分组；没有该分类的发布和整月一起隐藏，节奏线换成这一类的柱高。
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-filter-type]")];
  for (const button of buttons) button.addEventListener("click", () => {
    const type = button.dataset.filterType ?? "all";
    page.dataset.filter = type;
    if (type !== "all") {
      beforeFilter ??= details.map((item) => item.open);
      details.forEach((item) => { item.open = true; });
    } else if (beforeFilter) {
      details.forEach((item, index) => { item.open = beforeFilter![index]!; });
      beforeFilter = undefined;
    }
    for (const item of buttons) item.setAttribute("aria-pressed", String(item === button));
    document.querySelectorAll<HTMLElement>("[data-release]").forEach((release) => {
      release.hidden = type !== "all" && !release.querySelector(`[data-type="${type}"]`);
    });
    document.querySelectorAll<HTMLElement>("[data-month]").forEach((month) => {
      month.hidden = !month.querySelector("[data-release]:not([hidden])");
    });
    syncExpandAll();
  });

  // 跳到某次发布（节奏线、首页更新条、带锚点的链接）时，先展开它所在的月份和它自己，再滚过去并短暂标亮。
  function reveal(hash: string, smooth: boolean) {
    const target = hash.length > 1 ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
    if (!target?.matches("[data-release]")) return false;
    const month = target.closest<HTMLDetailsElement>("details");
    if (month) month.open = true;
    const own = target.querySelector<HTMLDetailsElement>(":scope > details");
    if (own) own.open = true;
    if (target.hidden) buttons.find((button) => button.dataset.filterType === "all")?.click();
    target.scrollIntoView({ behavior: smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto", block: "start" });
    target.classList.remove("is-flash");
    void target.offsetWidth;
    target.classList.add("is-flash");
    return true;
  }
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#release-"]');
    if (!link || !reveal(link.hash, true)) return;
    event.preventDefault();
    history.replaceState(null, "", link.hash);
  });
  window.addEventListener("hashchange", () => reveal(location.hash, true));
  if (location.hash) requestAnimationFrame(() => reveal(location.hash, false));

  // 节奏线悬停提示：当天日期、条数和标题。
  const tip = page.querySelector<HTMLElement>(".update-tip")!;
  page.querySelector(".update-rhythm-bars")?.addEventListener("pointermove", (event) => {
    const day = (event.target as Element).closest<HTMLElement>("[data-tip-title]");
    if (!day) { tip.hidden = true; return; }
    tip.replaceChildren(Object.assign(document.createElement("b"), { textContent: day.dataset.tipTitle }), day.dataset.tipText ?? "");
    tip.hidden = false;
    const { clientX: x, clientY: y } = event as PointerEvent;
    tip.style.left = `${Math.min(x + 12, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${y + 16 + tip.offsetHeight > innerHeight ? y - tip.offsetHeight - 10 : y + 16}px`;
  });
  for (const type of ["pointerleave", "click"]) page.querySelector(".update-rhythm-bars")?.addEventListener(type, () => { tip.hidden = true; });
}
