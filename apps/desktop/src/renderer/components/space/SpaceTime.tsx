import { useSyncExternalStore } from "react";
import { subscribeSessionClock } from "../sidebar/session-clock";
import { agoText } from "./roster/roster-format";

/** 与侧栏共用可见时钟，只更新相对时间文字。 */
export function SpaceTime({ at }: { readonly at: string }) {
  return useSyncExternalStore(subscribeSessionClock, () => agoText(at));
}
