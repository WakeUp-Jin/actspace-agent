// 首页区块的进场：带 data-reveal 的元素第一次进视口时出现一次，之后不再动。每种元素怎么出现写在 styles/home.css。
// 隐藏状态只在这段脚本跑起来之后才生效（html.reveal-on），脚本没跑、不支持或开了「减少动态效果」时内容照常显示。
export function initializeReveal(root: ParentNode = document): void {
  const items = [...root.querySelectorAll<HTMLElement>('[data-reveal]')];
  if (!items.length || !('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.documentElement.classList.add('reveal-on');
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      // 已经在视口上方的（带锚点打开、刷新后恢复了滚动位置）直接显示，往回滚时不再演一遍。
      if (!entry.isIntersecting && entry.boundingClientRect.bottom > 0) continue;
      entry.target.classList.add('is-in');
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -10% 0px', threshold: 0.01 });
  for (const item of items) observer.observe(item);
}
