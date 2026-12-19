/** 每条导航轨的每个 id 只有一个刻度。切换阅读位置只通知新旧两项，卸载即退订。 */
export function createActiveTurn() {
  let current: string | null = null;
  const markers = new Map<string, () => void>();
  return {
    isActive: (id: string) => current === id,
    subscribe(id: string, notify: () => void) {
      markers.set(id, notify);
      return () => { markers.delete(id); };
    },
    select(id: string | null) {
      if (current === id) return;
      const previous = current;
      current = id;
      if (previous !== null) markers.get(previous)?.();
      if (id !== null) markers.get(id)?.();
    },
  };
}

export type ActiveTurn = ReturnType<typeof createActiveTurn>;
