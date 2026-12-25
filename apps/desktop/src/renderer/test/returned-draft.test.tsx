import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSessionDrafts } from "../components/composer/composer-context";
import { returnMessageToInput } from "../session/return-to-input";
import { createSerialByKey } from "../session/serial-by-key";
import { createSessionLocalStore } from "../session/session-local-store";

const file = (id: string) => ({ id, kind: "file" as const, name: `${id}.txt`, path: `/${id}.txt` });

it("放回的消息和输入框里已有的内容合并；没挂载输入框时连着放回两条也都在", () => {
  const store = createSessionLocalStore();
  store.update("s", state => ({ ...state, composerText: "新写的", attachments: [file("b")] }));
  returnMessageToInput(store, "s", { text: "退回的", options: { attachments: [file("a")] } }, { error: "被拒绝" });
  expect(store.get("s")).toMatchObject({ composerText: "退回的\n\n新写的", attachments: [{ id: "a" }, { id: "b" }], draft: { text: "退回的\n\n新写的", error: "被拒绝" } });
  returnMessageToInput(store, "s", { text: "", options: { attachments: [file("c")] } });
  expect(store.get("s")).toMatchObject({ composerText: "退回的\n\n新写的", attachments: [{ id: "c" }, { id: "a" }, { id: "b" }] });
});

it("用户改过之后不再恢复旧草稿；原样写回时保留", () => {
  const store = createSessionLocalStore();
  const { result } = renderHook(() => useSessionDrafts(store, "s"));
  const restore = () => returnMessageToInput(store, "s", { text: "退回的", options: { attachments: [file("a")] } });
  restore();
  const { draft } = store.get("s");
  act(() => { result.current.writeDraft("s", "退回的"); result.current.writeAttachmentDraft("s", draft?.attachments ?? []); result.current.writeAnnotationDraft("s", []); });
  expect(store.get("s").draft).toBe(draft);
  act(() => result.current.writeDraft("s", "改过了"));
  expect(store.get("s").draft).toBeUndefined();
  restore();
  act(() => result.current.writeAttachmentDraft("s", []));
  expect(store.get("s").draft).toBeUndefined();
});

it("同一个 key 依次执行，前一个失败也继续；不同 key 不等待", async () => {
  const serial = createSerialByKey();
  let fail!: (error: Error) => void;
  const first = serial("a", () => new Promise<never>((_, reject) => { fail = reject; }));
  const second = vi.fn(async () => "second");
  const other = vi.fn(async () => "other");
  const queued = serial("a", second);
  void serial("b", other);
  expect(other).toHaveBeenCalled();
  await Promise.resolve();
  expect(second).not.toHaveBeenCalled();
  fail(new Error("no"));
  await expect(first).rejects.toThrow("no");
  await expect(queued).resolves.toBe("second");
});
