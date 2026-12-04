import type { SpaceMessageIndexEntry } from "@actspace/shared";
import { COORD_TAB, partyKey, type TabKey } from "../model/space-selectors";

/**
 * 星点飞行（规范第 18 节）：只在顶部 Agent 标签之间飞，飞到后目标标签「顶」一下（bump，600ms）。
 * 调用方负责判断「是不是实时的新消息、当前是不是在这个 Space 的对话页」；这里管标签在不在、同不同一个、动效本身。
 */

const FLIGHT_MS = 560;
const BUMP_MS = 600;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const tabElement = (key: TabKey): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-tab-id="${key.replace(/["\\]/g, "\\$&")}"]`);

/** 一条流水能不能飞：发送者和第一个接收者都是 Agent（协调或成员），外部来源、用户都不飞。返回两端的标签 key。 */
export function flightEnds(entry: SpaceMessageIndexEntry): { from: TabKey; to: TabKey } | null {
  if (entry.kind !== "agent" && entry.kind !== "result") return null;
  const from = partyKey(entry.from);
  const first = entry.to[0];
  const to = first ? partyKey(first) : null;
  if (!from || !to || from === to) return null;
  return { from, to };
}

/** 新成员被拉进来：协调 Agent → 成员。 */
export const joinFlightEnds = (agentId: TabKey): { from: TabKey; to: TabKey } => ({ from: COORD_TAB, to: agentId });

let flightCount = 0;
/** 测试和调试用：已经开始的飞行次数。 */
export const startedFlights = (): number => flightCount;

/** 在下一帧（标签已经渲染出来）飞一次。标签不存在、被滚出视野、减少动态：不飞。 */
export function playStarFlight(from: TabKey, to: TabKey): void {
  if (from === to || prefersReducedMotion()) return;
  requestAnimationFrame(() => {
    const fromEl = tabElement(from);
    const toEl = tabElement(to);
    if (!fromEl || !toEl) return;
    const a = fromEl.getBoundingClientRect();
    const b = toEl.getBoundingClientRect();
    if (a.width === 0 || b.width === 0) return;
    flightCount += 1;
    const star = document.createElement("div");
    star.className = "space-star";
    star.setAttribute("aria-hidden", "true");
    const x0 = a.left + a.width / 2;
    const y0 = a.top + a.height / 2;
    const dx = b.left + b.width / 2 - x0;
    const dy = b.top + b.height / 2 - y0;
    star.style.left = `${x0}px`;
    star.style.top = `${y0}px`;
    document.body.appendChild(star);
    const finish = () => {
      star.remove();
      toEl.classList.remove("space-tab-bump");
      void toEl.offsetWidth; // 重新触发动画
      toEl.classList.add("space-tab-bump");
      window.setTimeout(() => toEl.classList.remove("space-tab-bump"), BUMP_MS);
    };
    if (typeof star.animate !== "function") { finish(); return; }
    const animation = star.animate(
      [{ transform: "translate(0,0) scale(0.6)", opacity: 0.9 }, { transform: `translate(${dx * 0.5}px,${dy * 0.5 - 10}px) scale(1.15)`, opacity: 1 }, { transform: `translate(${dx}px,${dy}px) scale(0.7)`, opacity: 0.9 }],
      { duration: FLIGHT_MS, easing: "cubic-bezier(0.3, 0.1, 0.3, 1)" },
    );
    animation.onfinish = finish;
    animation.oncancel = () => star.remove();
  });
}
