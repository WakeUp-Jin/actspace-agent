import { restoreSpace } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";

/** 取回一个已归档的 Space（Space 菜单、横幅、左栏都用）：成功 toast「已取回「X」」，失败 toast 后端给的原因。 */
export async function restoreSpaceWithToast(spaceId: string, name: string): Promise<void> {
  try {
    await restoreSpace(spaceId);
    notifySpace(`已取回「${name}」`);
  } catch (failure) {
    notifySpace(describeFailure(failure, "没能取回，请稍后重试。"));
  }
}
