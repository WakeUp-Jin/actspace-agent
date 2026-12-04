import type { SpaceParty } from "@actspace/shared";
import { resolveParty, type ResolvedParty } from "../model/space-selectors";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

export type PartiesView = { readonly parties: readonly ResolvedParty[]; readonly spaceAvatar: number; readonly archived: boolean };

const EMPTY: PartiesView = { parties: [], spaceAvatar: 1, archived: false };

/** 把一组「谁」解成名字和头像；成员信息没变就不重画。Space 详情还没到时给空。 */
export function useParties(spaceId: string, parties: readonly SpaceParty[]): PartiesView {
  return useSpaceSlice<PartiesView>(spaceId, (model) => {
    const detail = model.detail;
    if (!detail) return EMPTY;
    return { parties: parties.map((party) => resolveParty(detail, party)), spaceAvatar: detail.space.avatar, archived: detail.space.state === "archived" };
  }, jsonEqual);
}

/** 当前 Space 是否已归档（只读）。 */
export function useArchived(spaceId: string): boolean {
  return useSpaceSlice(spaceId, (model) => model.detail?.space.state === "archived");
}
