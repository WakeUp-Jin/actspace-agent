import { createHash, randomUUID } from "node:crypto";
import { AppendOnlyJsonl } from "@actspace/append-store";
import { MainAgentInbox } from "@actspace/agent";
import {
  homePath,
  SPACE_MESSAGE_PREVIEW_CHARS,
  SpaceServiceError,
  type ContextTextGetter,
  type SpaceDeliverRequest,
  type SpaceMessageIndexEntry,
  type SpaceMessagePageQuery,
  type SpaceParty,
  type SpaceRecord,
  SpaceMessageCounter,
  type SpaceStatsMessages,
} from "@actspace/shared";
import type { SessionHandle } from "@actspace/session-persistence";
import type { SpaceRuntimePort } from "./ports.js";
import { agentMessage, resultText, spaceText, type SpaceTextName } from "./texts.js";

type IndexRow = Omit<SpaceMessageIndexEntry, "seq"> & { readonly previewSource?: "event" };
const DELIVERED = Symbol.for("actspace.space.delivered");
/** Old previews contain only the envelope header. Normalize once per loaded row; never read history. */
function readLegacyPreview(row: IndexRow): string {
  return row.kind === "external" && row.previewSource === undefined && row.preview.startsWith('<external_event source="')
    ? "（早期记录，没有保存内容预览）"
    : row.preview;
}
/** Incremental journal projection also survives a crash between inbox commit and index append. */
function receiptInSession(session: SessionHandle, id: string): string | undefined {
  return session.journal
    .project(
      DELIVERED,
      () => new Map<string, string>(),
      (state, event) => {
        if (event.type !== "agent/inbox/spliced") return state;
        const data = event.data as { operation?: string; notice?: { taskId?: string; title?: string } };
        if (data.operation === "enqueue" && data.notice?.taskId?.startsWith("space:"))
          state.set(data.notice.taskId.slice(6), data.notice.title ?? "");
        return state;
      },
    )
    .get(id);
}
export class SpaceMessages {
  #t(name: SpaceTextName, variables?: Record<string, string>): string {
    return spaceText(name, variables, this.getText);
  }
  readonly #entries: SpaceMessageIndexEntry[] = [];
  readonly #byId = new Map<string, SpaceMessageIndexEntry>();
  readonly #external = new Map<string, SpaceMessageIndexEntry>();
  /** 按方向的条数，随 `#fold` 逐条累加（打开时回放一遍，之后每条新消息 +1）。 */
  readonly #counter = new SpaceMessageCounter();
  readonly #log: AppendOnlyJsonl<IndexRow>;
  constructor(
    dataRoot: string,
    spaceId: string,
    private readonly getText?: ContextTextGetter,
    private readonly textsForSession?: (sessionId: string) => Promise<ContextTextGetter>,
  ) {
    this.#log = new AppendOnlyJsonl({
      root: homePath(dataRoot, "spaces", spaceId),
      fileName: "messages.jsonl",
      validate: (row) => {
        if (
          !row.id ||
          !row.at ||
          typeof row.preview !== "string" ||
          row.preview.length > SPACE_MESSAGE_PREVIEW_CHARS * 2 ||
          !["agent", "result", "external", "reply"].includes(row.kind)
        )
          throw new Error("Invalid Space message index.");
      },
    });
  }
  async open(): Promise<void> {
    await this.#log.open((row, seq) => this.#fold({ ...row, preview: readLegacyPreview(row) }, seq));
  }
  close(): Promise<void> {
    return this.#log.close();
  }
  #fold(row: IndexRow, seq: number): void {
    const entryRow = { ...row };
    delete entryRow.previewSource;
    const entry = Object.freeze({ ...entryRow, seq });
    this.#entries.push(entry);
    this.#byId.set(entry.id, entry);
    if (entry.kind === "external" && entry.eventId) this.#external.set(entry.eventId, entry);
    this.#counter.add(entry);
  }
  /** 消息往来的方向计数（统计标签用），读累加值，不遍历 `#entries`。 */
  counts(): SpaceStatsMessages {
    return this.#counter.counts();
  }
  page(query: SpaceMessagePageQuery = {}) {
    const before = query.before ?? this.#entries.length + 1;
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(before) || before < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new SpaceServiceError("INVALID_ARGUMENT", "Message page requires before >= 1 and limit between 1 and 200.");
    const end = Math.min(before - 1, this.#entries.length),
      start = Math.max(0, end - limit);
    return { entries: this.#entries.slice(start, end), ...(start > 0 ? { nextBefore: start + 1 } : {}) };
  }
  async deliver(
    space: SpaceRecord,
    request: SpaceDeliverRequest,
    runtime: SpaceRuntimePort,
    onEntry: (entry: SpaceMessageIndexEntry) => void,
    stableId?: string,
  ) {
    const wake = request.kind === "result"
      ? { resumePaused: false, resumeAfterFailure: request.notice.outcome !== "interrupted" }
      : { resumePaused: true };
    if (stableId && this.#byId.has(stableId)) {
      const old = this.#byId.get(stableId)!;
      await runtime.wakeSession(space.coordinator.sessionId, { resumePaused: false });
      return { messageId: old.id, delivered: old.to, at: old.at };
    }
    let from: SpaceParty, to: readonly SpaceParty[], text: string, senderId: string, name: string, role: string;
    if (request.kind === "external") {
      const old = this.#external.get(request.event.id);
      if (old) {
        // A retry also repairs a crash after the index commit but before wake scheduling.
        await runtime.wakeSession(space.coordinator.sessionId, {
          resumePaused: true,
          prepare: (s) => runtime.prepare(s, space.coordinator.model),
        });
        return { messageId: old.id, delivered: old.to, at: old.at };
      }
      from = { kind: "external", source: request.source, name: request.event.sender.name ?? request.event.sender.id };
      to = [{ kind: "coordinator" }];
      text = request.text;
      senderId = `external:${request.source}`;
      name = senderId;
      role = "external";
    } else if (request.kind === "result") {
      const member = space.members.find(
        (m) => m.agentId === request.notice.agentId && m.sessionId === request.notice.sessionId,
      );
      if (!member) throw new SpaceServiceError("NOT_MEMBER", this.#t("resultSenderGone"));
      from = { kind: "agent", agentId: member.agentId, name: request.notice.agentName };
      to = [{ kind: "coordinator" }];
      text = resultText(request.notice, this.getText);
      senderId = member.agentId;
      name = request.notice.agentName;
      role = "worker";
    } else if (request.kind === "reply") {
      from = { kind: "coordinator" };
      to = [{ kind: "external", source: request.source }];
      text = request.text;
      senderId = "main";
      name = this.#t("senderCoordinator");
      role = "coordinator";
    } else {
      from = request.from;
      to = request.to;
      text = request.text;
      if (!to.length) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("recipientRequired"));
      if (
        from.kind === "agent" &&
        !space.members.some((m) => m.agentId === (from as Extract<SpaceParty, { kind: "agent" }>).agentId)
      )
        throw new SpaceServiceError("NOT_MEMBER", this.#t("senderNotMember"));
      if (from.kind === "agent") {
        senderId = from.agentId;
        name = from.name ?? from.agentId;
        role = "worker";
      } else if (from.kind === "external") {
        senderId = `external:${from.source}`;
        name = from.name ?? from.source;
        role = "external";
      } else {
        senderId = from.kind === "user" ? "user" : "main";
        name = this.#t(from.kind === "user" ? "senderUser" : "senderCoordinator");
        role = from.kind;
      }
    }
    const recipients = [
      ...new Map(
        to.map((p) => {
          const sessionId =
            p.kind === "coordinator"
              ? space.coordinator.sessionId
              : p.kind === "agent"
                ? space.members.find((m) => m.agentId === p.agentId)?.sessionId
                : undefined;
          if (request.kind !== "reply" && !sessionId)
            throw new SpaceServiceError("NOT_MEMBER", this.#t("recipientNotMember"));
          return [sessionId ?? "external", { party: p, sessionId }];
        }),
      ).values(),
    ];
    const id =
      stableId ??
      (request.kind === "external"
        ? `msg_${createHash("sha256")
            .update(JSON.stringify([space.id, request.event.id]))
            .digest("hex")}`
        : `msg_${randomUUID()}`);
    let at = new Date().toISOString();
    const opened: Array<{ session: SessionHandle; party: SpaceParty }> = [];
    for (const recipient of recipients) {
      if (!recipient.sessionId || request.kind === "reply") continue;
      try {
        const session = await runtime.open(recipient.sessionId);
        const previous = receiptInSession(session, id);
        if (previous) at = previous;
        else {
          const getText = this.textsForSession ? await this.textsForSession(recipient.sessionId) : this.getText;
          const content = request.kind === "result" ? resultText(request.notice, getText) : text;
          await new MainAgentInbox(session).enqueue(
            request.kind === "external" ? text : agentMessage(name, role, content, getText),
            { taskId: `space:${id}`, kind: "space", title: at, status: request.kind },
            { source: "agent_message", senderId },
          );
        }
        // A retry may see an enqueue in memory whose first flush failed. Commit it before indexing.
        await session.flush();
        opened.push({ session, party: recipient.party });
      } catch (cause) {
        throw new SpaceServiceError("DELIVERY_FAILED", this.#t("deliveryFailed", { sessionId: recipient.sessionId }), {
          cause,
        });
      }
    }
    const row: IndexRow = {
      id,
      at,
      kind: request.kind,
      from,
      to: recipients.map((r) => r.party),
      // 结果通知的动态预览取成员最后的回复，不是整段「成员 X 做完了一轮……」模板；没有回复时退回整段文字。
      preview: [...(request.kind === "external" ? request.event.text : request.kind === "result" && request.notice.lastReply.trim() ? request.notice.lastReply : text)]
        .slice(0, SPACE_MESSAGE_PREVIEW_CHARS)
        .join(""),
      ...(request.kind === "result" ? { outcome: request.notice.outcome } : {}),
      ...(request.kind === "external"
        ? { eventId: request.event.id, subscriptionId: request.subscriptionId, previewSource: "event" as const }
        : request.kind === "reply"
          ? { eventId: request.eventId, subscriptionId: request.subscriptionId }
          : request.kind === "agent" && request.taskId
            ? { taskId: request.taskId }
            : {}),
    };
    await this.#log.append(row, (record, seq) => this.#fold(record, seq));
    onEntry(this.#entries.at(-1)!);
    for (const { session } of opened) await runtime.wakeSession(session.header.sessionId, wake);
    return { messageId: id, delivered: row.to, at };
  }
}
