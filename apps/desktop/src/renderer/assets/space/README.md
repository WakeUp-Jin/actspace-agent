# Space 头像素材

- `space-*.png` 和 `ball-*.png` 来自 `docs/design-docs/多智能体协作/assets/demo/` 的 256px PNG，用 `sips -Z 128` 缩到 128px，文件名不变。
- `space-*.png`（6 张）：Space 头像，按创建顺序轮换。
- `ball-*.png`（5 张）：Space 里新起的 Actor 的小球头像，按 id 固定映射。
- 映射在 `components/space/avatar/avatar-assets.ts`：数组顺序决定映射，不要重排。
- `server-agent.png`：所有服务器 Agent 共用的蓝底深蓝猫咪固定头像，按 `origin: "server"`（id `agt_peer_` 开头）画，不参加头像补号。由获批 Demo 的原始矢量 `docs/design-docs/多智能体协作/assets/demo/server-agent-cat.svg` 导出为 128×128 PNG。同目录的 `server-agent-avatar-source.png` 仅保留作旧版 A4 历史原图。
