import { ChevronLeft, ClipboardPaste, Server, Unlock } from "lucide-react";
import { useState } from "react";
import { goBack, navigate } from "../../app/router";
import { defaultDeviceName } from "../../connection/saved-hosts";
import { useHosts, useHostsStore } from "../../connection/use-hosts";
import { Button } from "../../ui/Button";
import { HeaderButton } from "../../ui/PageHeader";
import { Pressable } from "../../ui/Pressable";
import { cx } from "../../ui/cx";
import { describeConnectError, type ConnectField, type ConnectMessage } from "./connect-errors";
import { canReadClipboard } from "../../ui/clipboard";

function FieldError({ id, message }: { readonly id: string; readonly message: string | undefined }) {
  return message ? <p id={id} role="alert" className="m-0 mt-1.5 text-act-sm leading-snug text-danger">{message}</p> : null;
}

/** 连接页（规范 §5）：连接码一个输入框，或地址 + 配对码。第一次打开直接是它；之后从设置页进入，左上角有返回。 */
export function ConnectPage() {
  const store = useHostsStore();
  const { hosts } = useHosts();
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ConnectMessage | null>(null);
  const at = (field: ConnectField) => (error?.field === field ? error.message : undefined);
  const manual = code.trim() === "" && (address.trim() !== "" || pairCode.trim() !== "");

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setCode(text.trim()); setError(null);
    } catch { setError({ field: "connection-code", message: "浏览器不允许读取剪贴板，请长按输入框粘贴" }); }
  };
  const submit = async () => {
    if (busy) return;
    if (!manual && !code.trim()) return setError({ field: "connection-code", message: "请粘贴连接码，或填写服务器地址和配对码" });
    if (manual && !address.trim()) return setError({ field: "address", message: "请填写服务器地址" });
    if (manual && !pairCode.trim()) return setError({ field: "code", message: "请填写配对码" });
    setBusy(true); setError(null);
    try {
      await store.pair(manual ? { address, code: pairCode } : { connectionCode: code.trim() }, defaultDeviceName());
      navigate({ name: "home" }, { replace: true });
    } catch (reason) {
      setError(describeConnectError(reason, manual ? "manual" : "code"));
    } finally { setBusy(false); }
  };

  return (
    <div className="page">
      {hosts.length > 0 ? (
        <header className="page-header"><div className="page-header-bar"><HeaderButton label="返回" onClick={goBack}><ChevronLeft size={22} aria-hidden /></HeaderButton></div></header>
      ) : null}
      <div className="page-scroll">
        <form className="mx-auto flex min-h-full w-full max-w-[480px] flex-col px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(56px,calc(env(safe-area-inset-top)+40px))]" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <span className="grid size-12 place-items-center rounded-act-lg bg-action text-on-action"><Server size={24} aria-hidden /></span>
          <h1 className="m-0 mb-1.5 mt-5 text-act-title font-semibold tracking-tight">连接到你的 Agent</h1>
          <p className="m-0 mb-6 text-act-md leading-relaxed text-text-muted">在服务器上运行 ActSpace 后，终端会显示一条连接码。粘贴到下面，或手动填写地址和配对码。</p>
          <label htmlFor="connect-code" className="text-act-xs font-medium text-text-faint">连接码</label>
          <div className="relative">
            <input id="connect-code" value={code} onChange={event => { setCode(event.target.value); setError(null); }} placeholder="actspace://43.142.183.224:4317/K7QD-M2XP" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-invalid={error?.field === "connection-code" || undefined} aria-describedby="connect-code-error" className={cx("connect-field pr-[88px] font-mono text-act-md", error?.field === "connection-code" && "is-invalid")} />
            {canReadClipboard() && <Pressable onClick={() => void paste()} className="hit absolute right-1.5 top-[12px] inline-flex h-[34px] w-auto items-center gap-1.5 rounded-act-md bg-surface-subtle px-3 text-act-base font-medium text-text-main"><ClipboardPaste size={14} aria-hidden />粘贴</Pressable>}
          </div>
          <FieldError id="connect-code-error" message={at("connection-code")} />
          <div className="my-5 flex items-center gap-3 text-act-xs text-text-faint"><span className="h-px flex-1 bg-line" /><span>或手动填写</span><span className="h-px flex-1 bg-line" /></div>
          <div className="grid grid-cols-[1.35fr_1fr] gap-3">
            <div>
              <label htmlFor="connect-address" className="text-act-xs font-medium text-text-faint">服务器地址</label>
              <input id="connect-address" value={address} onChange={event => { setAddress(event.target.value); setError(null); }} placeholder="IP:端口" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-invalid={error?.field === "address" || undefined} aria-describedby="connect-address-error" className={cx("connect-field font-mono text-act-md", error?.field === "address" && "is-invalid")} />
            </div>
            <div>
              <label htmlFor="connect-pair" className="text-act-xs font-medium text-text-faint">配对码</label>
              <input id="connect-pair" value={pairCode} onChange={event => { setPairCode(event.target.value); setError(null); }} placeholder="XXXX-XXXX" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} aria-invalid={error?.field === "code" || undefined} aria-describedby="connect-pair-error" className={cx("connect-field font-mono text-act-md uppercase", error?.field === "code" && "is-invalid")} />
            </div>
          </div>
          <FieldError id="connect-address-error" message={at("address")} />
          <FieldError id="connect-pair-error" message={at("code")} />
          {at("form") ? <p role="alert" className="m-0 mt-3 text-act-sm text-danger">{at("form")}</p> : null}
          <Button type="submit" variant="primary" block busy={busy} className="mt-5 min-h-[46px] rounded-act-md">连接</Button>
          <div className="flex-1" />
          <p className="m-0 mt-10 flex items-center justify-center gap-1.5 text-center text-act-xs text-text-faint"><Unlock size={13} aria-hidden className="flex-none" />连接未加密，只在信任的网络或自己的服务器上使用</p>
        </form>
      </div>
    </div>
  );
}
