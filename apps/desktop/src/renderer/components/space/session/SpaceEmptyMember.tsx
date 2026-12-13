import { useSpaceModel } from "../model/space-store-registry";
import { tabInfo, type TabKey } from "../model/space-selectors";
import { DockTray } from "../dock/DockTray";
import { ArchivedBanner } from "./ArchivedBanner";
import { MemberHeader } from "./MemberHeader";
import { BREAKOUT_CLASS, SCROLL_CLASS, STACK_CLASS } from "./session-styles";

/**
 * 远程成员第一次调用之前的面板（V2-04 第 3 节）：只有成员资料，没有对话过程，也没有输入框。
 * 打开面板不为它建会话，也不读对方；先发过文件也一样（会话只是空着，里面没有消息）。
 * 连不上时头部那一行写「连不上」；这里不写别的说明。
 */
export function SpaceEmptyMember({ spaceId, tabKey }: { spaceId: string; tabKey: TabKey }) {
  const detail = useSpaceModel(spaceId).detail;
  const info = detail ? tabInfo(detail, tabKey) : null;
  const member = info?.member ?? null;
  if (!detail || !info || !member) return null;
  const archived = detail.space.state === "archived";
  return (
    <section className="flex h-full min-h-0 flex-col bg-surface" aria-label={`${info.name}的对话`} data-member-empty>
      <div className="relative min-h-0 flex-1">
        <div className={SCROLL_CLASS} aria-label="对话消息">
          <div className={STACK_CLASS}>
            <div className={BREAKOUT_CLASS}><MemberHeader spaceId={spaceId} member={member} /></div>
          </div>
        </div>
      </div>
      <div className="shrink-0 pb-3 pt-1">
        {archived ? <ArchivedBanner spaceId={spaceId} spaceName={detail.space.name} /> : <DockTray spaceId={spaceId} tabKey={tabKey} />}
      </div>
    </section>
  );
}
