import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { MOCK_DOCS_SHOWCASE_PATH } from "./docs-fixture";
import { MARKDOWN_SHOWCASE_IMAGE_PATH } from "./markdown-fixture";
import { appendMockMessage, type MockDb } from "./mock-db";
import type { MockSpaceStore } from "./space-store";
import { MOCK_SPACE_IDS } from "./space-fixture";

/**
 * `?mock=space&deliverables=on`：「结算页改版」的协调者和「文档整理」各多一轮带交付卡片（一张图、一个 Markdown）
 * 和读文件行的回复，用来检查 Space 里点文件在右栏打开。
 */
export function seedSpaceDeliverables(db: MockDb, store: MockSpaceStore): void {
  const space = store.spaces.get(MOCK_SPACE_IDS.checkout);
  if (!space) return;
  const sessionIds = [space.record.coordinator.sessionId, space.record.members.find((member) => member.agentId === "agt_doc")?.sessionId];
  for (const sessionId of sessionIds) {
    const session = sessionId ? db.sessions.get(sessionId) : undefined;
    if (!session) continue;
    const runId = db.nextId("space-deliverables");
    appendMockMessage(db, session, "user", "把架构图和排版说明交给我。", runId);
    const tool = (name: string, args: Record<string, RuntimeJsonValue>, result: Record<string, RuntimeJsonValue>) => {
      const message = appendMockMessage(db, session, "tool", "", runId);
      session.messages[session.messages.length - 1] = { ...message, tool: { name, args, result } };
    };
    tool("read_file", { path: MOCK_DOCS_SHOWCASE_PATH }, { status: "completed", summary: `Read ${MOCK_DOCS_SHOWCASE_PATH}` });
    const files = [{ path: MARKDOWN_SHOWCASE_IMAGE_PATH, description: "架构图" }, { path: MOCK_DOCS_SHOWCASE_PATH, description: "排版说明" }];
    tool("present", { files }, { status: "completed", summary: "Presented 2 files", detail: [{ label: "present", value: { files } }] });
    appendMockMessage(db, session, "assistant", `交付好了，说明在 \`${MOCK_DOCS_SHOWCASE_PATH}\`。`, runId);
  }
}
