import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homePath, type ComputerUseApplicationRequest, type ComputerUseDecideApplicationInput } from "@actspace/shared";
import { HostError, HostRequestError } from "@actspace/shared/host-protocol";
import { ComputerUseProviderError, type ComputerUseApplication, type ComputerUseBinding } from "@actspace/computer-use";
import type { HostInvocation } from "@actspace/tool-runtime";
import type { HostApprovalBroker } from "./approval.js";
import { SerialGate, writeDurableJson } from "./storage.js";

// Only a signed application fingerprint is durable. Session, window and user data stay out of this file.
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const maxApps = 1024;
export class ApplicationGrants {
  readonly #path: string;
  readonly #gate = new SerialGate();
  #cache?: Set<string>;
  constructor(root: string) { this.#path = homePath(root, "computerUseApplications"); }

  async #read(): Promise<Set<string>> {
    if (this.#cache) return this.#cache;
    const ids = new Set<string>();
    try {
      // Windows has no POSIX owner bits or O_NOFOLLOW. Check the directory entry
      // against the open handle when the portable Host runs with a test provider.
      const entry = process.platform === "win32" ? await lstat(this.#path) : undefined;
      if (entry && !entry.isFile()) return ids;
      const file = await open(this.#path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 80 * 1024) return ids;
        if (entry) {
          if (stat.dev !== entry.dev || stat.ino !== entry.ino) return ids;
        } else if ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) return ids;
        const record = JSON.parse(await file.readFile("utf8"));
        if (record?.version === 1 && Array.isArray(record.applications) &&
            record.applications.length <= maxApps && record.applications.every(validId)) {
          for (const id of record.applications) ids.add(id);
        }
      } finally { await file.close(); }
    } catch (e) {
      if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    return this.#cache = ids;
  }
  // One load per profile. Steady-state checks use the signed ID, never Session history.
  has(id: string) { return this.#gate.run(async () => validId(id) && (await this.#read()).has(id)); }
  remember(id: string) {
    return this.#gate.run(async () => {
      const ids = new Set(await this.#read());
      if (!validId(id) || ids.size >= maxApps) throw new ComputerUseProviderError("forbidden");
      ids.add(id);
      await writeDurableJson(this.#path, { version: 1, applications: [...ids] });
      this.#cache = ids;
    });
  }
  reset() {
    return this.#gate.run(async () => {
      this.#cache = new Set();
      await writeDurableJson(this.#path, { version: 1, applications: [] });
    });
  }
}

type Question = {
  sessionId: string; connectionId: string; requestId: string;
  preview: ComputerUseApplicationRequest; choice?: number;
};
export type ApplicationAccess = "saved" | "full-access" | "auto-review";
type Access = { binding: ComputerUseBinding; remember: boolean; access: ApplicationAccess };

/** The ordinary broker manages the wait and audit trail. Only its originating desktop can
 * select a window or explicitly save a grant, and only from the Host's immutable candidates. */
export class ApplicationApprovals {
  #question?: Question;
  constructor(readonly grants: ApplicationGrants) {}

  preview(connectionId: string, sessionId: string, requestId: string) {
    const q = this.#question;
    return q && q.sessionId === sessionId && q.connectionId === connectionId && q.requestId === requestId &&
      q.choice === undefined ? q.preview : null;
  }

  decide(connectionId: string, input: ComputerUseDecideApplicationInput, broker: HostApprovalBroker) {
    const { sessionId, requestId, decision, windowIndex } = input;
    const question = this.#question;
    const view = this.preview(connectionId, sessionId, requestId);
    if (!question || !view) throw new HostError("CONFLICT", "Application request is no longer available");
    if (decision === "deny") {
      if (windowIndex !== undefined) throw new HostRequestError("Unexpected window");
      broker.decideApplication(sessionId, requestId, "deny");
      return;
    }
    if (decision !== (view.needsOpen ? "open" : view.alreadyAllowed ? "choose" : "always") ||
        (view.windows.length ? windowIndex === undefined || !Number.isInteger(windowIndex) || windowIndex < 0 ||
          windowIndex >= view.windows.length : windowIndex !== undefined)) throw new HostRequestError("Invalid application decision");
    broker.decideApplication(sessionId, requestId, "once");
    question.choice = windowIndex ?? 0;
  }

  // Opening is a separate, one-shot, desktop-only decision. It never creates a grant.
  async confirmOpen(call: HostInvocation, connectionId: string, app: ComputerUseApplication, purpose: string, signal: AbortSignal) {
    if (!validId(app.id) || !app.name.trim() || app.windows.length || !app.needsOpen)
      throw new ComputerUseProviderError("target_lost");
    const question: Question = { sessionId: call.sessionId, connectionId, requestId: "",
      preview: { name: app.name, purpose, windows: [], alreadyAllowed: false, needsOpen: true } };
    const mode = call.mode();
    try {
      const result = await call.review({
        mode, signal, manualOnly: true, reason: "打开应用或恢复窗口。此操作不会授予操控权限。",
        onRequest: id => {
          if (signal.aborted) throw new ComputerUseProviderError("cancelled");
          question.requestId = id;
          this.#question = question;
        },
      });
      if (signal.aborted || mode !== call.mode()) throw new ComputerUseProviderError("cancelled");
      if (result !== "manual" || question.choice !== 0) throw new ComputerUseProviderError("forbidden");
    } finally {
      if (this.#question === question) this.#question = undefined;
    }
  }

  async authorize(call: HostInvocation, connectionId: string, app: ComputerUseApplication, purpose: string, signal: AbortSignal, afterOpen = false): Promise<Access> {
    if (!validId(app.id) || !app.name.trim() || app.windows.length < 1 || app.windows.length > 32 ||
        new Set(app.windows.map(w => w.id)).size !== app.windows.length) throw new ComputerUseProviderError("target_lost");
    const saved = await this.grants.has(app.id);
    const multi = app.windows.length > 1;
    const bind = (index: number) => ({ applicationId: app.id, windowId: app.windows[index]!.id });
    while (!signal.aborted) {
      const mode = call.mode();
      const alreadyAllowed = saved || mode === "full-access";
      if (alreadyAllowed && !multi && !afterOpen) return { binding: bind(0), access: saved ? "saved" : "full-access", remember: false };
      const windows = multi ? app.windows.map((win, i) => win.title.trim() || `未命名窗口 ${i + 1}`) : [];
      const question: Question = { sessionId: call.sessionId, connectionId, requestId: "",
        preview: { name: app.name, purpose, windows, alreadyAllowed, ...(afterOpen ? { afterOpen: true as const } : {}) } };
      try {
        const result = await call.review({
          mode, signal, manualOnly: multi || afterOpen,
          reason: afterOpen ? "应用已打开，请回到 ActSpace 确认后台操控。" : alreadyAllowed ? "请选择要操作的窗口。" : "允许 Agent 在后台截图、点击和输入。仅本人选择始终允许才会记住应用。",
          onRequest: id => {
            if (signal.aborted) throw new ComputerUseProviderError("cancelled");
            question.requestId = id;
            this.#question = question;
          },
        });
        if (signal.aborted) break;
        if (result === "deny") throw new ComputerUseProviderError("forbidden");
        if (result === "mode-changed" || mode !== call.mode()) continue;
        if (result === "auto" && !multi && mode === "auto-review") return { binding: bind(0), remember: false, access: "auto-review" };
        if (result !== "manual" || question.choice === undefined) throw new ComputerUseProviderError("forbidden");
        return { binding: bind(question.choice), remember: !alreadyAllowed, access: alreadyAllowed && !saved ? "full-access" : "saved" };
      } finally {
        if (this.#question === question) this.#question = undefined;
      }
    }
    throw new ComputerUseProviderError("cancelled");
  }
}
