import { subagentKindLabel, type MessageBlock } from "@actspace/shared";
import { isFailedBlock, isOutcomeUnknownBlock } from "../timeline-model";
import { ToolLine } from "./ToolLine";

const text = (block: MessageBlock, keys: readonly string[]): string => {
  const record = block as Record<string, unknown>;
  for (const key of keys) if (typeof record[key] === "string" && record[key]) return record[key] as string;
  return "";
};

/** 其余工具的动作与目标，一行中文；没有专用文案的显示工具给出的标题。 */
export function genericLine(block: MessageBlock): { verb: string; target: string } {
  switch (block.kind) {
    case "directory_list": return { verb: "列出了", target: block.path };
    case "delete": return { verb: "删除了", target: block.filePath };
    case "media_analysis": return { verb: "分析了", target: block.mediaName };
    case "image_generation": return { verb: "生成了图片", target: block.promptPreview || block.displayText };
    case "present": return { verb: "展示了", target: block.files.map(file => file.path).join(", ") || block.displayText };
    case "agent": return { verb: subagentKindLabel({ ...(block.subagentKind ? { subagentKind: block.subagentKind } : {}), ...(block.preset ? { preset: block.preset } : {}), ...(block.agentKind ? { agentKind: block.agentKind } : {}) }), target: text(block, ["description", "title", "promptPreview"]) };
    default: return { verb: text(block, ["title", "displayText", "description"]) || block.kind, target: "" };
  }
}

/** 没有专用样式的工具块：一行动作 + 目标。 */
export function GenericToolRow({ block }: { readonly block: MessageBlock }) {
  const status = "status" in block ? block.status : undefined;
  const failed = isFailedBlock(block) || ("isError" in block && block.isError === true);
  const running = status === "running" || status === "pending";
  const line = genericLine(block);
  // 结果未知的工具不能沿用「删除了」「分析了」这类已完成的动词。
  const { verb, target } = isOutcomeUnknownBlock(block) ? { verb: "结果未知", target: line.target || line.verb } : line;
  return <ToolLine verb={verb} target={target} title={target} running={running} error={failed} />;
}
