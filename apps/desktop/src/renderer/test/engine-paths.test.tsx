import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { EnginePathSettings } from "../components/settings/EnginePathSettings";
import { resetEngineCache, useEngineModels, useEngineStatus } from "../components/space/model/use-engine";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); resetEngineCache(); });

it("keeps both engine choices independent and leaves the previous path intact on cancel or error", async () => {
  const user = userEvent.setup();
  const select = vi.fn().mockResolvedValueOnce({ canceled: true })
    .mockResolvedValueOnce({ error: "无法运行所选文件。" })
    .mockResolvedValueOnce({ state: { custom: true, path: "/new/claude" } });
  setupBridge({ "engines.selectPath": select });
  render(<EnginePathSettings />);
  await screen.findByText("/usr/local/bin/claude");
  const choose = screen.getByRole("button", { name: "选择文件，Claude Code" });
  await user.click(choose);
  expect(screen.getByText("/usr/local/bin/claude")).toBeTruthy();
  await user.click(choose);
  expect(await screen.findByRole("alert")).toHaveTextContent("无法运行所选文件");
  expect(screen.getByText("/usr/local/bin/claude")).toBeTruthy();
  await user.click(choose);
  expect(await screen.findByText("/new/claude")).toBeTruthy();
  expect(screen.getByText("/usr/local/bin/codex")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Claude Code 恢复自动查找" }));
  expect(await screen.findByText("/usr/local/bin/claude")).toBeTruthy();
});

function Consumer() {
  const status = useEngineStatus("codex");
  const { models } = useEngineModels("codex", true);
  return <output>{status.status === "ready" && status.available ? "ready" : "missing"} {models[0]?.id}</output>;
}

it("refreshes open consumers and ignores stale version and model responses after a path change", async () => {
  let oldStatus!: (status: { available: boolean }) => void;
  let oldModels!: (models: { id: string }[]) => void;
  const detect = vi.fn().mockImplementationOnce(() => new Promise(resolve => { oldStatus = resolve; }))
    .mockResolvedValue({ available: true });
  const models = vi.fn().mockImplementationOnce(() => new Promise(resolve => { oldModels = resolve; }))
    .mockResolvedValue([{ id: "fresh" }]);
  setupBridge({ "engines.detect": detect, "engines.models": models });
  const user = userEvent.setup();
  render(<><EnginePathSettings /><Consumer /></>);
  await screen.findByText("/usr/local/bin/codex");
  await user.click(screen.getByRole("button", { name: "选择文件，Codex" }));
  await waitFor(() => expect(screen.getByText("ready fresh")).toBeTruthy());
  await act(async () => { oldStatus({ available: false }); oldModels([{ id: "old" }]); });
  expect(screen.getByText("ready fresh")).toBeTruthy();
});

it("refreshes open consumers when a missing CLI is found on retry", async () => {
  const user = userEvent.setup();
  const detect = vi.fn().mockResolvedValueOnce({ available: false }).mockResolvedValue({ available: true });
  let installed = false;
  setupBridge({
    "engines.detect": detect,
    "engines.models": async () => [{ id: "model" }],
    "engines.getPath": async engine => engine === "codex" && !installed
      ? { custom: false, reason: "找不到 Codex" }
      : { custom: false, path: "/bin/" + engine },
  });
  render(<><EnginePathSettings /><Consumer /></>);
  await screen.findByText("missing model");
  installed = true;
  await user.click(await screen.findByRole("button", { name: "重新检测 Codex" }));
  await screen.findByText("/bin/codex");
  await screen.findByText("ready model");
});
