/** 页内目录（文档右栏、博客文章右侧）：滚动时标出当前所在的小节。 */
export function initializeTocSpy(): void {
  const links = [...document.querySelectorAll<HTMLAnchorElement>("[data-toc-link]")];
  const targets = links
    .map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))))
    .filter((element): element is HTMLElement => element !== null);
  if (!targets.length) return;
  let scheduled = false;
  const spy = () => {
    scheduled = false;
    let current = targets[0];
    for (const target of targets) {
      if (target.getBoundingClientRect().top < 140) current = target;
    }
    for (const link of links) link.classList.toggle("is-active", decodeURIComponent(link.hash.slice(1)) === current?.id);
  };
  addEventListener("scroll", () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(spy);
  }, { passive: true });
  spy();
}
