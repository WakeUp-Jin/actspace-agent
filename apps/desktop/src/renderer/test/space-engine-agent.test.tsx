import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceMemberView } from "@actspace/shared";
import { AddMemberDialog } from "../components/space/dialogs/AddMemberDialog";
import { MemberSettingsDialog } from "../components/space/dialogs/MemberSettingsDialog";
import { resetEngineCache } from "../components/space/model/use-engine";
import { NewSessionAgentChip } from "../components/space/roster/NewSessionAgentPicker";
import { draftAgentStore } from "../session/draft-agent-store";
import { RosterPage } from "../components/space/roster/RosterPage";
import { ENGINE_META, effortOptionsOf, engineModelText, engineOfAgentId, modelOptionsOf, nextEngineModel, unavailableText } from "../components/space/roster/engine-agent";
import { setupBridge } from "./helpers/bridge";

const CODEX_MODELS = [
  { id: "gpt-6.1-sol", label: "gpt-6.1-sol", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-6.1-mini", label: "gpt-6.1-mini", efforts: ["low", "medium", "high"] },
];

beforeEach(() => { resetEngineCache(); });
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

function Harness({ initial = null }: { initial?: string | null }) {
  const [agentId, setAgentId] = useState<string | null>(initial);
  return <RosterPage agentId={agentId} onSelectAgent={setAgentId} onNewSession={() => undefined} onOpenSession={() => undefined} onOpenSpace={() => undefined} onOpenEvolution={() => undefined} />;
}

describe("引擎 Agent 的纯函数", () => {
  it("按固定 id 认出引擎；说明文字优先用驱动给的原因，没有就写没找到命令", () => {
    expect(engineOfAgentId("agt_claude-code")).toBe("claude-code");
    expect(engineOfAgentId("agt_codex")).toBe("codex");
    expect(engineOfAgentId("agt_fe")).toBeUndefined();
    expect(unavailableText("claude-code")).toBe("本机没有找到 claude 命令");
    expect(unavailableText("codex")).toBe("本机没有找到 codex 命令");
    expect(unavailableText("codex", "codex 坏了")).toBe("codex 坏了");
    expect(ENGINE_META.codex.name).toBe("Codex");
  });

  it("模型文字：都没选写默认；只选了推理强度，模型位置写默认", () => {
    expect(engineModelText(undefined)).toBe("默认");
    expect(engineModelText({})).toBe("默认");
    expect(engineModelText({ model: "opus", effort: "high" })).toBe("opus · high");
    expect(engineModelText({ model: "opus" })).toBe("opus");
    expect(engineModelText({ effort: "low" })).toBe("默认 · low");
  });

  it("下拉第一项总是默认；已存的值不在列表里也补一项；本机没装时只剩默认", () => {
    expect(modelOptionsOf([], undefined)).toEqual([{ value: "", label: "默认" }]);
    expect(modelOptionsOf(CODEX_MODELS, "old-model").map((option) => option.value)).toEqual(["", "gpt-6.1-sol", "gpt-6.1-mini", "old-model"]);
    expect(effortOptionsOf(CODEX_MODELS, "gpt-6.1-mini", undefined).map((option) => option.value)).toEqual(["", "low", "medium", "high"]);
    expect(effortOptionsOf([], undefined, undefined)).toEqual([{ value: "", label: "默认" }]);
  });

  it("改模型时旧的推理强度这个模型不支持就清掉；选默认就是不传这一项", () => {
    expect(nextEngineModel(CODEX_MODELS, { model: "gpt-6.1-sol", effort: "xhigh" }, { model: "gpt-6.1-mini" })).toEqual({ model: "gpt-6.1-mini" });
    expect(nextEngineModel(CODEX_MODELS, { model: "gpt-6.1-sol", effort: "high" }, { model: "gpt-6.1-mini" })).toEqual({ model: "gpt-6.1-mini", effort: "high" });
    expect(nextEngineModel(CODEX_MODELS, { model: "gpt-6.1-sol", effort: "high" }, { model: "" })).toEqual({ effort: "high" });
    expect(nextEngineModel(CODEX_MODELS, { model: "gpt-6.1-sol", effort: "high" }, { effort: "" })).toEqual({ model: "gpt-6.1-sol" });
  });
});

describe("名册里的引擎 Agent", () => {
  it("卡片带「临时」和官方标志，普通 Agent 没有", async () => {
    setupBridge({}, "space");
    render(<Harness />);
    const card = await screen.findByRole("button", { name: /Codex/ });
    expect(within(card).getByText("临时")).toBeInTheDocument();
    expect(card.querySelector("[data-engine-logo]")).not.toBeNull();
    expect(within(screen.getByRole("button", { name: /前端 Agent/ })).queryByText("临时")).toBeNull();
  });

  it("详情：没有「编辑」「删除」；配置里是模型和推理强度，改了就存，只传 engineModel", async () => {
    const update = vi.fn(({ agentId, patch }: { agentId: string; patch: object }) => ({ ok: true as const, value: { id: agentId, ...patch } }));
    setupBridge({ "agents.update": update as never }, "space");
    const user = userEvent.setup();
    render(<Harness initial="agt_codex" />);
    expect(await screen.findByRole("heading", { name: /Codex/ })).toBeInTheDocument();
    expect(screen.getByText("临时")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    await user.click(await screen.findByRole("combobox", { name: "Codex 的模型" }));
    await user.click(await screen.findByRole("option", { name: "gpt-6.1-sol" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ agentId: "agt_codex", patch: { engineModel: { model: "gpt-6.1-sol" } } }));
    await user.click(await screen.findByRole("combobox", { name: "Codex 的推理强度" }));
    await user.click(await screen.findByRole("option", { name: "high" }));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith({ agentId: "agt_codex", patch: { engineModel: { model: "gpt-6.1-sol", effort: "high" } } }));
  });

  it("本机没装 claude：卡片和详情写「不可用」，悬停写没找到命令，下拉只有默认，不能新建会话", async () => {
    window.history.replaceState({}, "", "/?claude=missing");
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<Harness />);
    const card = await screen.findByRole("button", { name: /Claude Code/ });
    expect(await within(card).findByText("不可用")).toHaveAttribute("title", "本机没有找到 claude 命令");
    await user.click(card);
    expect(await screen.findByRole("button", { name: "在它下面新建会话" })).toBeDisabled();
    await user.click(await screen.findByRole("combobox", { name: "Claude Code 的模型" }));
    expect(await screen.findAllByRole("option")).toHaveLength(1);
  });

  it("Codex 读不到模型列表：给一行失败和「重试」", async () => {
    window.history.replaceState({}, "", "/?codexModels=fail");
    setupBridge({}, "space");
    render(<Harness initial="agt_codex" />);
    expect(await screen.findByText("读不到 Codex 的模型列表")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});

describe("成员设置弹窗里的引擎 Agent", () => {
  const member = (agentId: string, name: string) => ({ agentId, name, description: "", avatar: 1, local: false }) as unknown as SpaceMemberView;

  it("Claude Code：下拉是引擎自己的模型，不是 ActSpace 的模型；没有「配置」；点保存才存 engineModel", async () => {
    const update = vi.fn(({ agentId, patch }: { agentId: string; patch: object }) => ({ ok: true as const, value: { id: agentId, ...patch } }));
    setupBridge({ "agents.update": update as never }, "space");
    const user = userEvent.setup();
    render(<MemberSettingsDialog open onOpenChange={() => undefined} member={member("agt_claude-code", "Claude Code")} />);
    expect(await screen.findByText("临时")).toBeInTheDocument();
    await user.click(await screen.findByRole("combobox", { name: "Claude Code 的模型" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["默认", "Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"]);
    await user.click(screen.getByRole("option", { name: "Sonnet 5.5" }));
    expect(screen.queryByText("配置")).toBeNull();
    expect(update).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox", { name: "Claude Code 的推理强度" }));
    await user.click(await screen.findByRole("option", { name: "high" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ agentId: "agt_claude-code", patch: { engineModel: { model: "sonnet", effort: "high" } } }));
  });

  it("Codex 读不到模型列表：只剩「默认」，给一行失败和「重试」", async () => {
    window.history.replaceState({}, "", "/?codexModels=fail");
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<MemberSettingsDialog open onOpenChange={() => undefined} member={member("agt_codex", "Codex")} />);
    expect(await screen.findByText("读不到 Codex 的模型列表")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Codex 的模型" }));
    expect(await screen.findAllByRole("option")).toHaveLength(1);
  });
});

describe("加成员弹窗", () => {
  it("引擎 Agent 带「临时」；已在 Space 里的灰着并标「已在这个 Space」", async () => {
    setupBridge({}, "space");
    render(<AddMemberDialog open onOpenChange={() => undefined} spaceId="spc_checkout" memberAgentIds={["agt_claude-code"]} />);
    const claude = await screen.findByRole("button", { name: /Claude Code/ });
    expect(claude).toBeDisabled();
    expect(claude).toHaveTextContent("已在这个 Space");
    expect(claude).toHaveTextContent("临时");
    expect(screen.getByRole("button", { name: /Codex/ })).toBeEnabled();
  });
});

describe("新建会话页的 Agent 选择器", () => {
  // 这个钩子比文件顶上的 cleanup 先跑：先卸载，选择器才不会在 act 之外收到这次清空。
  afterEach(() => { cleanup(); draftAgentStore.set(null); });

  it("引擎 Agent 带「临时」；没装 claude 时标「不可用」，不能选，悬停写原因", async () => {
    window.history.replaceState({}, "", "/?claude=missing");
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<NewSessionAgentChip />);
    await user.click(screen.getByRole("button", { name: "选择和谁开始" }));
    const claude = await screen.findByRole("menuitemradio", { name: /Claude Code/ });
    await waitFor(() => expect(claude).toHaveAttribute("data-disabled"));
    expect(claude).toHaveTextContent("临时");
    expect(claude).toHaveTextContent("不可用");
    expect(claude.querySelector("[title]")).toHaveAttribute("title", "本机没有找到 claude 命令");
    await user.click(claude);
    expect(draftAgentStore.get()).toBeNull();
    const codex = screen.getByRole("menuitemradio", { name: /Codex/ });
    expect(codex).toHaveTextContent("临时");
    expect(codex).not.toHaveAttribute("data-disabled");
    await user.click(codex);
    expect(draftAgentStore.get()).toBe("agt_codex");
  });
});
