import { LoaderCircle } from "lucide-react";
import { cn } from "../../ui/cn";

export type TestResult = { readonly ok: boolean; readonly text: string };

/** 「检查连接」的结果行：转圈「检查中…」，绿字通过，红字失败。 */
export function TestResultLine({ testing, result }: { testing: boolean; result: TestResult | null }) {
  if (testing) {
    return (
      <p role="status" className="flex items-center gap-1.5 text-act-xs text-text-muted">
        <LoaderCircle size={12} aria-hidden="true" className="motion-safe:animate-spin" />检查中…
      </p>
    );
  }
  if (!result) return null;
  return (
    <p role="status" data-testid="test-result" data-ok={result.ok} className={cn("text-act-xs", result.ok ? "text-operational" : "text-on-danger")}>{result.text}</p>
  );
}
