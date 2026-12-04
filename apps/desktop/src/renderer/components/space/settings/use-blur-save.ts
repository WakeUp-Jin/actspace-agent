import { useCallback, useEffect, useRef, useState } from "react";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";

/**
 * 设置页的「失焦自动保存」（规范第 11 节）：名字、工作目录、说明共用。
 * - 值没变（按保存的值比）不发请求；
 * - `validate` 返回文字：toast 这段文字并把输入还原成已保存的值；
 * - 保存失败：`error` 是后端的中文原因，输入保留，由字段下面写成红字；
 * - 成功：toast「已保存」。
 */
export function useBlurSave({ saved, save, normalize = (text) => text, validate }: {
  /** 后端现在的值（实时推送会更新它）。 */
  saved: string;
  save: (next: string) => Promise<unknown>;
  normalize?: (text: string) => string;
  /** 不合法时返回要 toast 的话。 */
  validate?: (next: string) => string | null;
}) {
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const base = useRef(saved);
  const dirty = useRef(false);
  const saving = useRef(false);
  // onBlur 里要读最新的草稿，又不想让回调随输入变化。
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const latest = useRef({ save, normalize, validate });
  latest.current = { save, normalize, validate };

  // 后端的值变了：没在编辑就跟着变。
  useEffect(() => {
    base.current = saved;
    if (!dirty.current) setDraft(saved);
  }, [saved]);

  const onChange = useCallback((next: string) => {
    dirty.current = true;
    setDraft(next);
  }, []);

  const onBlur = useCallback(async () => {
    if (saving.current) return;
    const { save: doSave, normalize: clean, validate: check } = latest.current;
    const next = clean(draftRef.current);
    const invalid = check?.(next) ?? null;
    if (invalid) {
      notifySpace(invalid);
      dirty.current = false;
      setError(null);
      setDraft(base.current);
      return;
    }
    if (next === base.current) {
      dirty.current = false;
      setError(null);
      setDraft(next);
      return;
    }
    saving.current = true;
    setError(null);
    try {
      await doSave(next);
      base.current = next;
      dirty.current = false;
      setDraft(next);
      notifySpace("已保存");
    } catch (failure) {
      setError(describeFailure(failure, "保存失败，请稍后重试。"));
    } finally {
      saving.current = false;
    }
  }, []);

  return { value: draft, onChange, onBlur: () => { void onBlur(); }, error };
}
