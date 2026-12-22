/**
 * 长代码块的折叠。构建时整块输出、按钮隐藏；有脚本才折起来并显示按钮，所以没有脚本时照样读得全。
 * 先露多少行在样式里（--code-fold-lines）。
 */
export function initializeCodeFold(): void {
  let folded = false;
  for (const card of document.querySelectorAll<HTMLElement>(".code.code-long")) {
    const button = card.querySelector<HTMLButtonElement>(".code-fold");
    const body = card.querySelector<HTMLElement>(".code-body");
    // 作者已经用 <details> 收起来的代码块不再折一层，点开就是全部。
    if (!button || !body || button.dataset.foldReady === "true" || card.closest("details")) continue;
    button.dataset.foldReady = "true";
    const expandLabel = button.textContent ?? "展开";
    const setFolded = (value: boolean) => {
      card.classList.toggle("is-folded", value);
      button.setAttribute("aria-expanded", String(!value));
      button.textContent = value ? expandLabel : "收起";
    };
    setFolded(true);
    button.hidden = false;
    folded = true;
    button.addEventListener("click", () => {
      const folding = !card.classList.contains("is-folded");
      setFolded(folding);
      // 从很靠下的地方收起时，代码块的开头已经在屏幕上方：把它带回来，不然眼前换成了后面的正文。
      const edge = Number.parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
      if (folding && card.getBoundingClientRect().top < edge) card.scrollIntoView({ block: "start" });
    });
    // 页内查找、拖选文字会把裁掉的部分滚进来：这时直接展开，并让页面跟过去，找到的那一行留在原处。
    body.addEventListener("scroll", () => {
      if (!card.classList.contains("is-folded") || body.scrollTop === 0) return;
      const shift = body.scrollTop;
      body.scrollTop = 0;
      setFolded(false);
      window.scrollBy({ top: shift, behavior: "instant" });
    });
  }
  // 折叠让它后面的内容整体上移；带着锚点打开页面时，重新对准锚点。
  if (folded && location.hash.length > 1) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
}
