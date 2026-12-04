import { useRef } from "react";
import type { SpaceDetail } from "@actspace/shared";

/** 行里只关心名字、头像、局部、是否等你决定；成员状态的其他变化（工作中 ↔ 空闲）不该让所有动态行重画。 */
function signatureOf(detail: SpaceDetail): string {
  const members = detail.members.map((m) => `${m.agentId}|${m.name}|${m.avatar}|${m.local ? 1 : 0}|${m.status === "awaiting-decision" ? 1 : 0}`).join(";");
  return `${detail.space.avatar}|${detail.space.state}|${detail.coordinator.status === "awaiting-decision" ? 1 : 0}#${members}`;
}

/** 只在这些字段真的变了才换对象，给 memo 的行当稳定 prop。 */
export function useStableDetail(detail: SpaceDetail | null): SpaceDetail | null {
  const ref = useRef<{ signature: string; detail: SpaceDetail } | null>(null);
  if (!detail) return null;
  const signature = signatureOf(detail);
  if (!ref.current || ref.current.signature !== signature) ref.current = { signature, detail };
  return ref.current.detail;
}
