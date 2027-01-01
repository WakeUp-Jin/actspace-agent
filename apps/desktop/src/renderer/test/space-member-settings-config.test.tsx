import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentDetail, SpaceMemberView } from "@actspace/shared";
import { MemberSettingsDialog } from "../components/space/dialogs/MemberSettingsDialog";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); });

const member = { agentId: "agt_fe", name: "前端 Agent", description: "", avatar: 1, local: false } as unknown as SpaceMemberView;

const detail: AgentDetail = {
  agent: { schemaVersion: 1, id: "agt_fe", name: "前端 Agent", description: "", avatar: 1, model: null, scope: "global", origin: "user", createdAt: "2026-12-01T00:00:00.000Z" },
  config: { bundles: ["文件读写", "终端"], contextFiles: ["AGENTS.md"] },
  spaces: [],
  recentSessions: [],
};

/** 弹窗里「配置」区块的两行：标签在左列，值在右列。 */
function configRows() {
  const bundles = screen.getByText("插件包");
  const context = screen.getByText("context 文件");
  const summary = bundles.parentElement as HTMLElement;
  return { bundles, context, summary, cells: Array.from(summary.children) as HTMLElement[] };
}

describe("成员设置弹窗的配置摘要", () => {
  it("「插件包」和「context 文件」都不折行，两行的值从同一列开始，右侧内容不被挤压", async () => {
    setupBridge({ "agents.detail": (() => Promise.resolve({ ok: true, value: detail })) as never }, "space");
    render(<MemberSettingsDialog open onOpenChange={() => undefined} member={member} />);
    expect(await screen.findByText("插件包")).toBeInTheDocument();

    const { bundles, context, summary, cells } = configRows();
    // 标签列按内容取宽（max-content）不换行，值列占满剩下的宽度（minmax(0, 1fr)）；两行共用同一套列，值从同一处开始。
    expect(summary).toHaveClass("grid", "grid-cols-[max-content_minmax(0,1fr)]");
    expect(context.parentElement).toBe(summary);
    for (const label of [bundles, context]) {
      expect(label).toHaveClass("whitespace-nowrap");
      // 上一次的 bug 是给标签写死 w-16，把「context 文件」拆成了两行。
      expect(label.className.split(/\s+/).some((name) => name.startsWith("w-"))).toBe(false);
    }

    // Grid 自动放置：第 0、2 个孩子是两行的标签，第 1、3 个是两行的值，所以两行的值同列同起点。
    expect(cells).toHaveLength(4);
    expect(cells[0]).toBe(bundles);
    expect(cells[2]).toBe(context);
    expect(cells[1]).toHaveTextContent("文件读写");
    expect(cells[1]).toHaveTextContent("终端");
    expect(cells[3]).toHaveTextContent("AGENTS.md");
    for (const value of [cells[1], cells[3]]) {
      // 值在第二列里自己换行，不把标签列撑宽，也不溢出到右侧。
      expect(value).toHaveClass("flex", "min-w-0", "flex-wrap");
    }
  });

  it("配置为空时两行的「没有」也共用同一列，标签仍不折行", async () => {
    const empty: AgentDetail = { ...detail, config: { bundles: [], contextFiles: [] } };
    setupBridge({ "agents.detail": (() => Promise.resolve({ ok: true, value: empty })) as never }, "space");
    render(<MemberSettingsDialog open onOpenChange={() => undefined} member={member} />);
    expect(await screen.findByText("插件包")).toBeInTheDocument();

    const { bundles, context, summary, cells } = configRows();
    expect(summary).toHaveClass("grid", "grid-cols-[max-content_minmax(0,1fr)]");
    expect(bundles).toHaveClass("whitespace-nowrap");
    expect(context).toHaveClass("whitespace-nowrap");
    expect(cells[1]).toHaveTextContent("没有");
    expect(cells[3]).toHaveTextContent("没有");
  });

  it("值列里的长文件名和长插件名能收缩并断行；chip 不再写死高度", async () => {
    const longFile = `${"a".repeat(45)}.md`;
    const longBundle = "b".repeat(55);
    const long: AgentDetail = { ...detail, config: { bundles: [longBundle], contextFiles: [longFile] } };
    setupBridge({ "agents.detail": (() => Promise.resolve({ ok: true, value: long })) as never }, "space");
    render(<MemberSettingsDialog open onOpenChange={() => undefined} member={member} />);
    expect(await screen.findByText(longFile)).toBeInTheDocument();

    // 子项要能在值列里收缩（min-w-0）并有断词机会（break-all），否则长名字会撑出弹窗（浏览器布局回归在
    // test:member-settings-layout 里量真实宽度）。
    expect(screen.getByText(longFile)).toHaveClass("min-w-0", "max-w-full", "break-all");
    const chip = screen.getByText(longBundle);
    expect(chip).toHaveClass("min-w-0", "max-w-full", "break-all", "min-h-5", "py-0.5", "leading-4");
    expect(chip).not.toHaveClass("h-5");
  });
});
