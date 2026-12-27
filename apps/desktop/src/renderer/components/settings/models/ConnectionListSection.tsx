import { Plus } from "lucide-react";
import { PROTOCOL_LABELS, findProviderTemplate, type ConnectionView } from "@actspace/shared";
import { distinctGroupLabels } from "../../../model-option-groups";
import { Button } from "../../ui/Button";
import { ProviderLogo } from "../ProviderLogo";
import { SettingGroup, SettingLinkRow, SettingTag, StatusDot, type StatusTone } from "../SettingsPrimitives";
import { hostOf, missingContextCount } from "./model-view";
import { useModelsPage } from "./ModelsPage";

export function connectionStatus(connection: ConnectionView): { tone: StatusTone; label: string } {
  if (!connection.enabled) return { tone: "off", label: "已停用" };
  if (connection.lastConnection.status === "available") return { tone: "ok", label: "已连接" };
  if (connection.lastConnection.status === "unavailable") return { tone: "error", label: "连接失败" };
  return { tone: "neutral", label: "未测试" };
}

export function ConnectionLogo({ connection, size }: { connection: ConnectionView; size?: "sm" | "md" }) {
  return <ProviderLogo logoKey={findProviderTemplate(connection.templateId)?.logoKey ?? "generic"} size={size} />;
}

/** 连接列表：一行一个连接，行尾依次是缺上下文的提醒、模型数、连接状态。点进去是连接详情。 */
export function ConnectionListSection({ connections }: { connections: readonly ConnectionView[] }) {
  const { go } = useModelsPage();
  const rows = distinctGroupLabels(connections.map(connection => ({ key: connection.connectionId, label: connection.label, connection })));
  return (
    <SettingGroup
      title="连接"
      headingLevel={3}
      action={(
        <Button onClick={() => go({ name: "catalog" })}>
          <Plus size={14} aria-hidden="true" />
          添加连接
        </Button>
      )}
    >
      {connections.length === 0 ? (
        <div className="py-4 text-act-sm text-text-faint">还没有连接。</div>
      ) : rows.map(({ label, connection }) => {
        const missing = missingContextCount(connection);
        const status = connectionStatus(connection);
        return (
          <SettingLinkRow
            key={connection.connectionId}
            leading={<ConnectionLogo connection={connection} size="sm" />}
            title={<>{label}{connection.relay ? <SettingTag>中转</SettingTag> : null}</>}
            description={hostOf(connection.baseUrl) || PROTOCOL_LABELS[connection.protocol]}
            trailing={(
              <>
                {missing > 0 ? <span className="mr-2 whitespace-nowrap text-act-xs tabular-nums text-warning max-[600px]:hidden">{missing} 个缺上下文</span> : null}
                <span className="mr-2 whitespace-nowrap text-act-xs tabular-nums text-text-muted">{connection.models.length} 个模型</span>
                <StatusDot tone={status.tone}>{status.label}</StatusDot>
              </>
            )}
            onClick={() => go({ name: "detail", connectionId: connection.connectionId })}
          />
        );
      })}
    </SettingGroup>
  );
}
