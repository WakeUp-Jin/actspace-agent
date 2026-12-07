import type { HostModelProgress, HostModelSourceView, HostSetModelRequest } from "@actspace/shared";
import type { DesktopBridge } from "@actspace/shared/desktop-bridge";
import type { MockClock } from "./clock";
import { emitMockHands, setHandModel } from "./hands-fixture";

/**
 * 服务器配模型的 mock：本机连接列表，和 `hosts.setModel` 的三步进度。
 * 手动填时模型名当触发器，浏览器里能走到每一种结果：
 * `busy…` 服务器忙；`reject…` 校验没通过；`manual…` 不在 systemd 下；`timeout…` 没重新连上；其他都成功。
 */

const MODEL_SOURCES: HostModelSourceView[] = [
  { connectionId: "mock-deepseek", providerId: "deepseek", templateId: "deepseek", label: "DeepSeek", protocolLabel: "OpenAI Chat", models: [{ id: "deepseek-chat", label: "DeepSeek Chat" }, { id: "deepseek-reasoner", label: "DeepSeek Reasoner" }], defaultModel: "deepseek-chat", selectable: true, reason: null },
  { connectionId: "mock-relay", providerId: "openrouter", templateId: "custom", label: "Anthropic 中转", protocolLabel: "Anthropic Messages", models: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" }, { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" }], defaultModel: null, selectable: true, reason: null },
  { connectionId: "mock-kimi", providerId: "kimi", templateId: "kimi", label: "Kimi", protocolLabel: "OpenAI Chat", models: [{ id: "kimi-k2", label: "Kimi K2" }], defaultModel: null, selectable: true, reason: null },
  { connectionId: "mock-plan", providerId: "openrouter", templateId: "openai-plan", label: "OpenAI 订阅", protocolLabel: "OpenAI Responses", models: [{ id: "gpt-5", label: "GPT-5" }], defaultModel: null, selectable: false, reason: "subscription" },
  { connectionId: "mock-lan", providerId: "openrouter", templateId: "custom", label: "内网网关", protocolLabel: "OpenAI Chat", models: [{ id: "qwen3", label: "Qwen3" }], defaultModel: null, selectable: false, reason: "unreachable" },
];

const STEP_MS = [600, 1500, 1200] as const;

export function createHostModelMock(clock: MockClock): Pick<DesktopBridge["hosts"], "modelSources" | "setModel"> {
  const { db } = clock;
  const setState = (connectionId: string, state: "connected" | "offline") => {
    db.hosts = db.hosts.map((host) => (host.id === connectionId ? { ...host, state, error: undefined } : host));
    clock.emit("hostsChanged", db.hosts);
  };
  return {
    modelSources: async () => MODEL_SOURCES.map((source) => ({ ...source })),
    setModel: ({ hostId, requestId, source }: HostSetModelRequest) => new Promise<HostModelProgress>((resolve) => {
      const host = db.hosts.find((item) => item.hostId === hostId);
      const elapsedMs = [0, 0, 0];
      const emit = (stage: HostModelProgress["stage"], state: HostModelProgress["state"], failure?: HostModelProgress["failure"]) => {
        const progress: HostModelProgress = { requestId, stage, state, elapsedMs: [...elapsedMs], ...(failure ? { failure } : {}) };
        clock.emit("hostModelProgress", progress);
        return progress;
      };
      const finish = (progress: HostModelProgress) => resolve(progress);
      if (!host) return finish(emit("write", "failed", { code: "error", message: "服务器没有连接，请先重新连接。" }));
      const trigger = source?.kind === "manual" ? source.model.trim().toLowerCase() : "";
      const model = source === null ? null : source.model;
      emit("write", "running");
      clock.schedule(() => {
        elapsedMs[0] = STEP_MS[0];
        if (trigger.startsWith("busy")) return finish(emit("write", "failed", { code: "busy" }));
        if (trigger.startsWith("reject")) return finish(emit("write", "failed", { code: "rejected", message: "baseUrl must be an https URL" }));
        setHandModel(db, host.id, model);
        if (trigger.startsWith("manual")) { emit("restart", "running"); return finish(emit("restart", "manual")); }
        emit("restart", "running");
        setState(host.id, "offline");
        clock.schedule(() => {
          elapsedMs[1] = STEP_MS[1];
          emit("reconnect", "running");
          clock.schedule(() => {
            elapsedMs[2] = STEP_MS[2];
            if (trigger.startsWith("timeout")) return finish(emit("reconnect", "failed", { code: "not-reconnected" }));
            setState(host.id, "connected");
            emitMockHands(clock);
            finish(emit("reconnect", "completed"));
          }, STEP_MS[2]);
        }, STEP_MS[1]);
      }, STEP_MS[0]);
    }),
  };
}
