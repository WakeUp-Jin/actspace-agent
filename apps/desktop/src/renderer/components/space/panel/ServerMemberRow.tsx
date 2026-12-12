import { memo, useMemo } from "react";
import { serverMemberLine, serverModeOf, useServerAgentView } from "../roster/server-agent";
import { MemberRow, type MemberRowProps } from "./MemberRow";

/**
 * 服务器成员的一行（界面规范第 23 节）：说明那句是固定的，开着「在服务器上」，关成手「手 · N 个工具」；
 * 服务器连不上或已移除时头像变灰、说明换成警告。行本身和别的成员一样，没有开关（开关在 Space 设置 › 成员）。
 */
export const ServerMemberRow = /* @__PURE__ */ memo(function ServerMemberRow(props: Omit<MemberRowProps, "line" | "server">) {
  const view = useServerAgentView({ id: props.member.agentId });
  const line = serverMemberLine(view, serverModeOf(props.member, view));
  const off = view.state !== "connected";
  const server = useMemo(() => ({ off, lineWarn: line.warn, noSettings: view.state === "removed" }), [off, line.warn, view.state]);
  return <MemberRow {...props} line={line.text} server={server} />;
});
