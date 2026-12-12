import type { HandCallParams, HandCallResponse, HandCancelParams, HandCancelResult, HandEvaluateParams, HandEvaluateResult, HandReadOutputParams, HandReadOutputResult, HandResultParams, HandResultResponse, HandToolsResult } from "@actspace/shared/host-protocol";
import type { NodeArtifactStore } from "./node-ports/artifact-store.js";

/**
 * 手服务在 Host 这一侧的样子。Host 只管线上的校验和转发，真正的执行在 `@actspace/hand-service`；
 * 这里只写结构，所以 Host 不依赖手服务这个包。设备 id 来自连接认证，不由客户端传。
 */
export interface HostHandPort {
  tools(): Promise<HandToolsResult>;
  evaluate(deviceId: string, params: HandEvaluateParams, ceiling?: () => HandCallParams["permissionMode"]): Promise<HandEvaluateResult>;
  call(deviceId: string, params: HandCallParams, ceiling?: () => HandCallParams["permissionMode"]): Promise<HandCallResponse>;
  readOutput(deviceId: string, params: HandReadOutputParams, read: NodeArtifactStore["readRangeForSession"]): Promise<HandReadOutputResult>;
  cancel(deviceId: string, params: HandCancelParams): Promise<HandCancelResult>;
  result(deviceId: string, params: HandResultParams, signal?: AbortSignal): Promise<HandResultResponse>;
  /** 手会话不出现在 `sessions.list` / `sessions.browse`。 */
  isHandSession(sessionId: string): boolean;
  /** 工具清单变了（服务器自进化长出新工具时）。 */
  onToolsChanged(listener: (digest: string) => void): () => void;
  /** 设备的第一条连接建立 / 最后一条连接断开：断线超过 30 秒的执行中调用作废成 `outcome-unknown`。 */
  deviceConnected(deviceId: string): void;
  deviceDisconnected(deviceId: string): void;
}
