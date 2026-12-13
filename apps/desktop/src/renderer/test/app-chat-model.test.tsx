import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

const CLAUDE = "openrouter:connection/relay/claude-sonnet-4.6";
const FLASH = "deepseek:connection/deepseek/deepseek-v4.1-flash";
const models = [
  { key: CLAUDE, label: "Claude Sonnet 4.6", provider: "openrouter", apiModel: "claude-sonnet-4.6" },
  { key: FLASH, label: "DeepSeek-V4.1-Flash", provider: "deepseek", apiModel: "deepseek-v4.1-flash" },
].map(model => ({
  ...model, thinkingDefault: false,
  capabilities: { thinkingToggle: true, reasoningEfforts: ["low", "high"], reasoningDefaultEffort: "low" },
}));

function setup() {
  const command = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
    snapshot: { sessionId, revision: 1, paused: false, queue: [], tasks: [], runs: [] },
  }));
  const submit = vi.fn(async () => ({ status: "submission-failed", acknowledgement: "rejected", message: "测试结束" }));
  const handle = setupBridge({
    "settings.get": async () => ({ defaultModelId: null }),
    "models.listUsable": async () => ({ models }),
    "tasks.command": command,
    "tasks.submit": submit,
  });
  const bindings = handle.db.settingsV4.settings.models.taskBindings;
  bindings.defaultChat = FLASH;
  bindings.thinking = { chat: "high" };
  render(<TooltipProvider><App /></TooltipProvider>);
  return {
    user: userEvent.setup(), command, submit,
    async changeDefault(model: typeof FLASH | typeof CLAUDE, thinking: "high" | "off" = "high") {
      bindings.defaultChat = model;
      bindings.thinking = { chat: thinking };
      await act(async () => handle.emit("settingsChanged", { revision: model, changedNamespaces: ["models"] }));
    },
  };
}

const flashButton = () => screen.findByRole("button", { name: /DeepSeek-V4.1-Flash/ });
const claudeButton = () => screen.findByRole("button", { name: /Claude Sonnet 4.6/ });
const newChat = () => screen.getByRole("button", { name: /^新建会话/ });

describe("本机普通新会话的模型", () => {
  it("按用途的完整模型编号和思考档位展示及首发，不使用列表第一项", async () => {
    const { user, command, submit } = setup();
    await flashButton();
    await user.type(await screen.findByLabelText("消息输入框"), "检查配置");
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(command).toHaveBeenCalledWith(expect.objectContaining({
      op: "configure", configuration: expect.objectContaining({ model: FLASH, thinkingEnabled: true, reasoningEffort: "high" }),
    }));
  });

  it("未手选的草稿跟随设置，草稿手选只保留到下一次新建", async () => {
    const { user, changeDefault } = setup();
    await flashButton();
    await changeDefault(CLAUDE);
    await claudeButton();
    await changeDefault(FLASH);
    await user.click(await flashButton());
    await user.click(await screen.findByRole("button", { name: "Claude Sonnet 4.6" }));
    await claudeButton();
    await changeDefault(FLASH, "off");
    await claudeButton();
    await user.click(newChat());
    await flashButton();
  });

  it("只调整会话用途的思考档位时，下一次首发也跟随", async () => {
    const { user, command, submit, changeDefault } = setup();
    await flashButton();
    await changeDefault(FLASH, "off");
    await user.type(await screen.findByLabelText("消息输入框"), "关闭思考");
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(command).toHaveBeenCalledWith(expect.objectContaining({
      op: "configure", configuration: expect.objectContaining({ model: FLASH, thinkingEnabled: false, reasoningEffort: undefined }),
    }));
  });

  it("已有会话的手选不带到下一份草稿", async () => {
    const { user, submit } = setup();
    await flashButton();
    await user.type(await screen.findByLabelText("消息输入框"), "已创建的会话");
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await user.click(await flashButton());
    await user.click(await screen.findByRole("button", { name: "Claude Sonnet 4.6" }));
    await claudeButton();
    await user.click(newChat());
    await flashButton();
  });
});
