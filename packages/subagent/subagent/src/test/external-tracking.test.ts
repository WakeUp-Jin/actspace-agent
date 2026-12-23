import { expect, it, vi } from "vitest";
import type { ExternalSubagentBackend } from "../external.js";
import { trackExternalSubagentTool } from "../tools.js";

it("registers the tool again after its removal timed out behind a running call", async () => {
  let ok = true;
  let changed!: () => void;
  const backend: ExternalSubagentBackend = {
    kind: "codex", label: "Codex", toolName: "agent_codex",
    available: async () => ok ? { ok: true, command: "/bin/codex" } : { ok: false, reason: "missing" },
  };
  const dispose = vi.fn(async () => {}).mockRejectedValueOnce(new Error("disposal timed out"));
  const register = vi.fn(() => ({ name: "agent_codex", dispose }));
  const tracked = await trackExternalSubagentTool(backend, async (_, callback) => { changed = callback; return () => {}; }, register as never);
  expect(register).toHaveBeenCalledTimes(1);

  ok = false;
  changed();
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  expect(tracked.service.availability).toEqual({ ok: false, reason: "missing" });

  ok = true;
  changed();
  await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(2));
  await tracked.dispose();
  expect(dispose).toHaveBeenCalledTimes(2);
});
