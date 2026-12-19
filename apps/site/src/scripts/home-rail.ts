// 候选 B 的章节导轨：滚到哪一问，左侧对应的条目就标成当前。
export function initializeRail() {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-rail-link]')];
  if (links.length === 0) return;
  const sections = links
    .map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))))
    .filter((section): section is HTMLElement => section !== null);
  const mark = (id: string) => {
    for (const link of links) {
      if (decodeURIComponent(link.hash.slice(1)) === id) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  };
  // 视口上方三分之一处的那一章算当前章。
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) if (entry.isIntersecting) mark(entry.target.id);
  }, { rootMargin: '-30% 0px -60% 0px' });
  for (const section of sections) observer.observe(section);
}
