import { deleteRowText, type MessageBlock } from "@actspace/shared";
import { ApprovalActions, ApprovalCard, ApprovalPath, ApprovalReason, splitApprovalPath, useApprovalDecision } from "./ApprovalParts";
import { ToolLogLine } from "./ToolLogLine";

type DeleteMessage = Extract<MessageBlock, { kind: "delete" }>;

export function DeleteFileBlock({ message, className }: { message: DeleteMessage; className?: string }) {
  const decision = useApprovalDecision(message.approvalRequestId);

  if (decision.resolved) {
    // 行内文字只写文件名，完整路径放 title（块里的 filePath 是完整路径）。
    const name = splitApprovalPath(message.filePath).base || message.filePath;
    const denied = decision.resolved === "deny";
    return (
      <ToolLogLine
        message={{
          ...message,
          status: denied ? "denied" : "running",
          displayText: deleteRowText(name, denied ? "denied" : undefined),
          isError: denied,
          approvalRequestId: undefined,
        }}
      />
    );
  }

  return (
    <ApprovalCard
      serverName={decision.serverName} serverTool={decision.serverTool}
      className={className}
      verb="删除"
      target={<ApprovalPath path={message.filePath} />}
      meta={<ApprovalReason reason={message.reason} />}
      actions={<ApprovalActions state={decision} primaryLabel="删除" primaryVariant="danger" />}
    />
  );
}
