import { describe, expect, it } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import {
  EMPTY_NOTICE_INDEX, indexSpaceNotices, spaceNoticeBody, spaceNoticeLabel, spaceNoticeMessageId, spaceNoticeSender, unescapeXml,
} from "../components/space/model/space-notices";

type Notice = Extract<MessageBlock, { kind: "background_notice" }>;
const notice = (id: string, over: Partial<Notice> = {}): Notice => ({
  kind: "background_notice", id, createdAt: "now", taskId: `space:${id}`, taskKind: "space", title: "09:12", status: "agent",
  content: `<agent_message from="后端" role="member">\n接口 &lt;定好了&gt; &amp; 可以接了\n</agent_message>`, ...over,
} as Notice);
const plain = (id: string): MessageBlock => ({ kind: "assistant", id, createdAt: "now", content: "x" }) as unknown as MessageBlock;

describe("Space 通知的纯函数", () => {
  it("流水 id 来自 taskId；不是 Space 通知返回 undefined", () => {
    expect(spaceNoticeMessageId({ taskId: "space:m12" })).toBe("m12");
    expect(spaceNoticeMessageId({ taskId: "bash_1" })).toBeUndefined();
  });

  it("还原转义；发信人从 <agent_message from> 取", () => {
    expect(unescapeXml("a &lt; b &amp;&amp; c &gt; d &quot;x&quot; &apos;y&apos;")).toBe(`a < b && c > d "x" 'y'`);
    expect(spaceNoticeSender(notice("m1").content)).toBe("后端");
    expect(spaceNoticeSender(`<agent_message from="A &amp; B" role="x">hi</agent_message>`)).toBe("A & B");
    expect(spaceNoticeSender("没有包装")).toBeUndefined();
  });

  it("正文：信去包装并还原转义；外部消息只去 <external_event> 包装", () => {
    expect(spaceNoticeBody(notice("m1"))).toBe("接口 <定好了> & 可以接了");
    const external = `<external_event source="feishu" subscription="产品群" from="张三" event="e1" at="x">\n注意：来自外面\n你们好 <b>\n</external_event>`;
    expect(spaceNoticeBody({ status: "external", content: external })).toBe("注意：来自外面\n你们好 <b>");
  });

  it("Space 以外打开时的标题：「{发信人} 发来消息」「外面来的消息」", () => {
    expect(spaceNoticeLabel(notice("m1"))).toBe("后端 发来消息");
    expect(spaceNoticeLabel({ status: "agent", content: "无包装" })).toBe("Space 里的成员 发来消息");
    expect(spaceNoticeLabel({ status: "external", content: "" })).toBe("外面来的消息");
  });
});

describe("indexSpaceNotices（信的原文索引）", () => {
  it("只收信（agent）；结果通知不收，外部消息收；key 是流水 id", () => {
    const index = indexSpaceNotices(EMPTY_NOTICE_INDEX, [notice("m1"), notice("m2", { status: "result" }), notice("m3", { status: "external" }), plain("a1")]);
    expect([...index.bodies.keys()]).toEqual(["m1", "m3"]);
    expect(index.bodies.get("m1")).toBe("接口 <定好了> & 可以接了");
  });

  it("只在末尾追加时只看新增部分；没变化返回同一个对象", () => {
    const first = [notice("m1"), plain("a1")];
    const one = indexSpaceNotices(EMPTY_NOTICE_INDEX, first);
    // 流式片段：长度没变、末尾那条换了内容
    const streamed = [first[0] as MessageBlock, { ...(first[1] as object), content: "xy" } as unknown as MessageBlock];
    expect(indexSpaceNotices(one, streamed)).toBe(one);
    // 追加：旧条目保留，新条目进来
    const two = indexSpaceNotices(one, [...streamed, notice("m2", { content: `<agent_message from="前端" role="member">\n好\n</agent_message>` })]);
    expect(two).not.toBe(one);
    expect([...two.bodies.keys()]).toEqual(["m1", "m2"]);
    expect(two.scanned).toBe(3);
  });

  it("开头换了（更早的历史加载进来）或变短时重扫", () => {
    const one = indexSpaceNotices(EMPTY_NOTICE_INDEX, [notice("m5")]);
    const loaded = indexSpaceNotices(one, [notice("m1"), notice("m5")]);
    expect([...loaded.bodies.keys()].sort()).toEqual(["m1", "m5"]);
    const shrunk = indexSpaceNotices(loaded, [notice("m9")]);
    expect([...shrunk.bodies.keys()]).toEqual(["m9"]);
  });
});
