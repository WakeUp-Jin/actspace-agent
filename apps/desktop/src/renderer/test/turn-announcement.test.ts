import { describe, expect, it } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { ANNOUNCED_REPLY_SOURCE_CHARS, speechTextFromMarkdown, turnEndAnnouncement } from "../components/conversation/turn-announcement";
import type { ConversationTurn } from "../components/conversation/turns";

/** 一轮结束时念给读屏软件的那句话（front-中间消息区规范「读屏结构」）。 */

const AT = "2026-12-21T00:00:00.000Z";
const user: Extract<MessageBlock, { kind: "user" }> = { kind: "user", id: "u1", content: "帮我看看", createdAt: AT };
const reply = (content: string, id = "a1"): MessageBlock => ({ kind: "assistant", id, content, createdAt: AT });
const read: MessageBlock = { kind: "read", id: "r1", filePath: "src/a.ts", createdAt: AT, status: "completed" } as MessageBlock;
const turn = (...messages: MessageBlock[]): ConversationTurn => ({ id: "t1", user, messages });

describe("speechTextFromMarkdown", () => {
  it("drops the markup and ends every block with a pause", () => {
    expect(speechTextFromMarkdown("## 结论\n\n改好了，**两处**都在 `TurnView.tsx` 里")).toBe("结论。 改好了，两处都在 TurnView.tsx 里。");
    expect(speechTextFromMarkdown("- 第一步\n- 第二步：跑测试\n  - 只跑改到的")).toBe("第一步。 第二步：跑测试。 只跑改到的。");
    expect(speechTextFromMarkdown("> 注意：先备份")).toBe("注意：先备份。");
    expect(speechTextFromMarkdown("~~旧方案~~作废")).toBe("旧方案作废。");
  });

  it("keeps the punctuation a block already ends with", () => {
    expect(speechTextFromMarkdown("好了！")).toBe("好了！");
    expect(speechTextFromMarkdown("原因有两个：\n\n1. 缓存没清")).toBe("原因有两个： 缓存没清。");
    expect(speechTextFromMarkdown("（详见下文。）")).toBe("（详见下文。）");
    // 补的句号跟着这一句的文字走：有中文用「。」，没有用「.」。
    expect(speechTextFromMarkdown("Done")).toBe("Done.");
    expect(speechTextFromMarkdown("运行 `pnpm test`")).toBe("运行 pnpm test。");
  });

  it("reads a link by its text and an image by its description, never the address", () => {
    expect(speechTextFromMarkdown("详见[设计文档](https://example.com/doc)，示意图 ![流程图](a.png)")).toBe("详见设计文档，示意图 流程图。");
    expect(speechTextFromMarkdown("![](a.png)")).toBe("图片。");
  });

  it("names a code block instead of reading its source", () => {
    expect(speechTextFromMarkdown("改成这样：\n\n```ts\nconst a = 1;\n```\n\n然后重启")).toBe("改成这样： 代码块。 然后重启。");
  });

  it("reads a table row by row", () => {
    expect(speechTextFromMarkdown("| 文件 | 行数 |\n| --- | --- |\n| a.ts | 12 |")).toBe("文件，行数。 a.ts，12。");
  });

  it("skips raw HTML, rules and definitions", () => {
    expect(speechTextFromMarkdown("第一段\n\n---\n\n<details>折叠</details>\n\n[x]: https://example.com\n\n第二段[^1]\n\n[^1]: 脚注")).toBe("第一段。 第二段。");
  });

  it("joins wrapped lines of a paragraph with a space", () => {
    expect(speechTextFromMarkdown("第一行\n第二行")).toBe("第一行 第二行。");
  });
});

describe("turnEndAnnouncement", () => {
  it("reads the final reply, not the narration between tools", () => {
    expect(turnEndAnnouncement(turn(reply("我先看一下文件", "a0"), read, reply("改好了，**两处**。")))).toBe("回复完成：改好了，两处。");
  });

  it("reads consecutive reply blocks as one reply", () => {
    expect(turnEndAnnouncement(turn(read, reply("第一段", "a1"), reply("第二段", "a2")))).toBe("回复完成：第一段。 第二段。");
  });

  it("reads only the beginning of a long reply and says so", () => {
    const long = "好".repeat(ANNOUNCED_REPLY_SOURCE_CHARS + 500);
    const text = turnEndAnnouncement(turn(reply(long)));
    expect(text).toBe(`回复完成，内容较长，只念开头：${"好".repeat(ANNOUNCED_REPLY_SOURCE_CHARS)}。`);
    // 后面的块整块超出范围时同样算没念完。
    expect(turnEndAnnouncement(turn(reply("好".repeat(ANNOUNCED_REPLY_SOURCE_CHARS), "a1"), reply("第二块", "a2")))).toMatch(/^回复完成，内容较长，只念开头：/);
  });

  it("reports a failed run with the error shown in the conversation", () => {
    const error: MessageBlock = { kind: "error", id: "e1", title: "rate_limited", content: "模型返回 429，请稍后再试", createdAt: AT, recoverable: true };
    expect(turnEndAnnouncement(turn(reply("写到一半"), error))).toBe("运行失败：模型返回 429，请稍后再试");
    expect(turnEndAnnouncement(turn({ ...error, content: "" }))).toBe("运行失败：rate_limited");
  });

  it("reports a stopped run and reads other closing notices as written", () => {
    const stopped: MessageBlock = { kind: "status", id: "s1", content: "Stopped", createdAt: AT, tone: "muted" };
    expect(turnEndAnnouncement(turn(reply("写到一半"), stopped))).toBe("已停止");
    const notice: MessageBlock = { kind: "status", id: "s2", content: "本轮达到工具调用上限，已停止。发送「继续」可以接着做。", createdAt: AT };
    expect(turnEndAnnouncement(turn(read, notice))).toBe("本轮达到工具调用上限，已停止。发送「继续」可以接着做。");
  });

  it("looks past a plugin edit's result row, which is queued after the reply", () => {
    const pluginEdit = { kind: "background_notice", id: "n1", content: "", createdAt: AT, taskId: "quiet-bash", taskKind: "plugin-edit", title: "插件修改 quiet-bash", status: "applied" } as MessageBlock;
    expect(turnEndAnnouncement(turn(reply("改好了。"), pluginEdit))).toBe("回复完成：改好了。");
    // 结果行排在错误行后面时，这一轮的结果仍然是失败，不能念成「回复完成」。
    const failed: MessageBlock = { kind: "error", id: "e1", title: "rate_limited", content: "模型返回 429，请稍后再试", createdAt: AT, recoverable: true };
    expect(turnEndAnnouncement(turn(reply("写到一半"), failed, pluginEdit))).toBe("运行失败：模型返回 429，请稍后再试");
  });

  it("stays silent when the turn still ends on the waiting-for-model row", () => {
    const modelWait: MessageBlock = { kind: "status", id: "run-1:model-wait", content: "Operating Space · Expanding", createdAt: AT };
    expect(turnEndAnnouncement(turn(reply("改好了。"), modelWait))).toBeNull();
  });

  it("says the context was compacted, and leaves a failed compaction to the block's own alert", () => {
    const compaction = (status: "completed" | "failed"): ConversationTurn => ({ id: "c1", user: null, messages: [{ kind: "context_compaction", id: "c1", status } as MessageBlock] });
    expect(turnEndAnnouncement(compaction("completed"))).toBe("上下文已压缩");
    expect(turnEndAnnouncement(compaction("failed"))).toBeNull();
  });

  it("only says the run ended when there is no reply to read", () => {
    expect(turnEndAnnouncement(turn(reply("我先看一下文件"), read))).toBe("运行结束");
    expect(turnEndAnnouncement(turn())).toBe("运行结束");
    expect(turnEndAnnouncement(turn(reply("   ")))).toBe("运行结束");
    expect(turnEndAnnouncement(undefined)).toBeNull();
  });
});
