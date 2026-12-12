import type { RemoteHandView, SshHostEntry } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { SettingTag, SettingsInput } from "../SettingsPrimitives";
import { CommandBlock } from "./CommandBlock";
import { ConnectedResult } from "./ConnectedResult";
import { HostPairingProgress } from "./HostPairingProgress";
import { RouteSegment } from "./RouteSegment";
import { useAddServer } from "./use-add-server";
import {
  EXPIRED_OR_USED_CODE_MESSAGE,
  PAIR_AGAIN_COMMAND,
  connectionError,
  deployCommand,
  portFailMessage,
  routePortLabel,
  routeSshLabel,
  sshHostOptionLabel,
  sshHostSelectOptions,
} from "./host-copy";

export type AddServerPanelProps = {
  /** 连接成功后调用（刷新列表）。 */
  onAdded: () => Promise<unknown>;
  /** 找刚添加的服务器的手 / Agent 视图，用来写结果行。 */
  viewOf: (connectionId: string) => RemoteHandView | undefined;
  /** 列表读取失败的原因（来自连接列表）。 */
  listError: string | null;
  /** 本机 SSH 配置里的主机，①的「服务器」下拉和②的「SSH 主机」下拉共用同一份。 */
  sshHosts?: readonly SshHostEntry[];
  busy?: boolean;
  onToggleEnabled?: (connectionId: string, enabled: boolean) => void;
  /** 收起这一组（「完成」按钮）。 */
  onDone?: () => void;
  /** 「配置模型」：先收起这一组，再展开列表里这台服务器的模型编辑区。 */
  onConfigureModel?: (connectionId: string) => void;
  /** 「新建会话」：关闭设置，新建一个运行位置是这台服务器的会话。 */
  onCreateSession?: (hostId: string) => void;
};

const STEP_LABEL_CLASS = "mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-action text-act-xs font-semibold text-on-action";
const LABEL_CLASS = "block space-y-1.5 text-act-sm text-text-main";
const ROUTE_LABEL_CLASS = "block text-act-sm font-medium text-text-main";

/** 添加服务器：①在本机仓库目录运行部署命令，②粘贴连接码。设计见 front-设置页规范 §9、agent-server-page-demo.html。 */
export function AddServerPanel({
  onAdded, viewOf, listError,
  sshHosts = [], busy: listBusy = false,
  onToggleEnabled = () => {}, onDone = () => {}, onConfigureModel = () => {}, onCreateSession = () => {},
}: AddServerPanelProps) {
  const add = useAddServer({ sshHosts, onAdded });
  const { info, busy, progress, portFail, expiredOrUsed, added } = add;
  const addedView = added ? viewOf(added.connectionId) : undefined;
  const shownError = add.error ?? (listError ? connectionError(listError) : null);
  const retryGeneric = progress?.state === "failed" || progress?.state === "cancelled";
  const showGenericSubmit = !portFail && !expiredOrUsed;
  const showRoute = info !== null && !expiredOrUsed;
  const progressForDisplay = progress && (portFail || expiredOrUsed) ? { ...progress, error: undefined } : progress;

  return (
    <div className="divide-y divide-line/60">
      <div className="grid grid-cols-[22px_minmax(0,1fr)] gap-3 px-4 py-4">
        <span className={STEP_LABEL_CLASS}>1</span>
        <div className="min-w-0 space-y-3">
          <h4 className="text-act-sm font-semibold text-text-main">在本机仓库目录运行</h4>
          {add.deployOptions.length > 0 ? (
            <label className={LABEL_CLASS}>
              <span>服务器</span>
              <Select
                ariaLabel="服务器" className="w-full max-w-72" value={add.deployHost} onValueChange={add.setDeployHost}
                options={add.deployOptions.map((entry) => ({ value: entry.alias, label: sshHostOptionLabel(entry) }))}
              />
            </label>
          ) : (
            <label className={LABEL_CLASS}>
              <span>SSH 主机</span>
              <SettingsInput width="md" mono autoComplete="off" autoCapitalize="off" value={add.deployHost} onChange={(event) => add.setDeployHost(event.target.value)} />
            </label>
          )}
          <CommandBlock command={deployCommand(add.deployHost)} />
        </div>
      </div>
      <form className="grid grid-cols-[22px_minmax(0,1fr)] gap-3 px-4 py-4" onSubmit={(event) => { event.preventDefault(); add.submit(); }}>
        <span className={STEP_LABEL_CLASS}>2</span>
        <div className="min-w-0 space-y-3">
          <h4 className="text-act-sm font-semibold text-text-main">粘贴连接码</h4>
          {!added ? (
            <>
              <div className="space-y-1.5">
                <div className="flex gap-2">
                  <SettingsInput
                    ref={add.inputRef} width="full" mono autoComplete="off" autoCapitalize="off"
                    placeholder="actspace://…" aria-label="连接码" value={add.text} disabled={busy}
                    invalid={add.bad} onChange={(event) => add.onText(event.target.value)}
                  />
                  {showGenericSubmit ? (
                    <Button type="submit" variant="primary" busy={busy} disabled={busy || !info || add.bad || !add.overrideOk}>
                      {busy ? "连接中…" : retryGeneric ? "重试" : "连接"}
                    </Button>
                  ) : null}
                </div>
                {add.bad ? (
                  <p role="alert" className="text-act-xs text-on-danger">连接码无效，请粘贴服务器上打印的以 actspace:// 或 actspace+ssh:// 开头的整行。</p>
                ) : info ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-act-xs" aria-label="解析结果">
                    <span className="text-text-faint">{info.kind === "ssh" ? "SSH 主机" : "地址"}</span>
                    <span className={add.needOverride ? "font-mono font-medium text-warning" : "font-mono font-medium text-text-main"}>
                      {info.kind === "ssh" ? `${info.alias}:${info.port}` : info.address}
                    </span>
                    {add.needOverride ? <SettingTag tone="warn">内网</SettingTag> : null}
                  </div>
                ) : null}
              </div>

              {showRoute ? (
                <div className="space-y-2">
                  <span className={ROUTE_LABEL_CLASS}>连接方式</span>
                  <RouteSegment
                    route={add.route} onChange={add.setRoute} disabled={busy}
                    directDisabled={info!.kind === "ssh"}
                    directTag={routePortLabel(info!.port)}
                    sshTag={routeSshLabel(add.route === "ssh", add.sshAlias)}
                  />
                  {add.route === "ssh" ? (
                    <Select
                      ariaLabel="SSH 主机" disabled={busy} className="w-full max-w-72" value={add.sshAlias} onValueChange={add.setSshAlias}
                      options={sshHostSelectOptions(sshHosts, add.sshAlias).map((entry) => ({ value: entry.alias, label: sshHostOptionLabel(entry) }))}
                    />
                  ) : null}
                </div>
              ) : null}

              {add.needOverride ? (
                <label className={LABEL_CLASS}>
                  <span>公网地址</span>
                  <SettingsInput
                    width="full" mono autoComplete="off" autoCapitalize="off" disabled={busy}
                    placeholder={info && info.kind === "direct" ? info.host : ""} value={add.override}
                    invalid={!add.overrideOk} onChange={(event) => add.setOverride(event.target.value)}
                  />
                  {!add.overrideOk ? <p role="alert" className="text-act-xs text-on-danger">只填主机，不带端口和路径。</p> : null}
                </label>
              ) : null}

              {progress ? <HostPairingProgress progress={progressForDisplay!} tickMs={add.pairing.tickMs} /> : null}

              {portFail ? (
                <>
                  <p role="alert" className="rounded-act-md bg-danger-soft px-3 py-2 text-act-sm text-on-danger">{portFailMessage(add.directAddress)}</p>
                  <div className="flex items-center gap-2">
                    <Button variant="secondary" onClick={add.cancelFail}>取消</Button>
                    <Button variant="primary" onClick={add.submit}>重试</Button>
                  </div>
                </>
              ) : null}

              {expiredOrUsed ? (
                <>
                  <p role="alert" className="rounded-act-md bg-danger-soft px-3 py-2 text-act-sm text-on-danger">{EXPIRED_OR_USED_CODE_MESSAGE}</p>
                  <div className="space-y-1.5">
                    <span className={ROUTE_LABEL_CLASS}>在服务器上运行</span>
                    <CommandBlock command={PAIR_AGAIN_COMMAND} />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="primary" onClick={add.repaste}>重新粘贴</Button>
                  </div>
                </>
              ) : null}

              {busy ? (
                <div className="flex items-center gap-2">
                  <Button variant="secondary" disabled={add.pairing.cancelling} onClick={() => { void add.pairing.cancel(); }}>
                    {add.pairing.cancelling ? "正在取消…" : "取消"}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <ConnectedResult
              name={added.name}
              route={add.route}
              view={addedView}
              busy={listBusy}
              onToggleEnabled={onToggleEnabled}
              onConfigureModel={() => { onDone(); onConfigureModel(added.connectionId); }}
              onCreateSession={() => onCreateSession(added.hostId)}
            />
          )}
          {shownError ? <p role="alert" className="text-act-sm text-on-danger">{shownError}</p> : null}
          {added ? <div className="flex items-center gap-2"><Button variant="primary" onClick={onDone}>完成</Button></div> : null}
        </div>
      </form>
    </div>
  );
}
