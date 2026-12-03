# 待办

## 种子 Agent 与「手」V1 剩下的验收（2026-12-02 晚上做）

V1 已经在 Docker arm64 容器和用户的 x64 云服务器（ssh 别名 `EV`）上验收通过，下面三项还没做。设计见 [种子 Agent 与「手」](design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)，验收步骤见 [执行计划](exec-plans/active/20261201-core-agent-seed-and-hand/acceptance.md)。

- [ ] **公网 IP 直连。** 在云安全组放行 TCP 4317（最好只放行自己的 IP），服务器上 `systemctl --user enable --now actspace-agent`，用 `actspace-agent pair --address <公网IP>` 生成连接码，桌面端直接粘贴连接，不走 SSH 转发。验完按需关掉端口或停服务。
- [ ] **发布到 npm（稳定后再发）。** 开发阶段不发官方 npm，用本机打包、scp 到服务器安装。稳定后：用户给出组织名，`! npm login` 登录一次；`ACTSPACE_NPM_SCOPE=@<组织> pnpm release:agent-cli` 打包后发布三个包，等 npmmirror 同步，在服务器上用文档里的一行命令安装，确认能装上并打印连接码。
- [ ] **验收后的收尾。** 上面两项都过了，删掉执行计划目录 `exec-plans/active/20261201-core-agent-seed-and-hand/` 和它在 `exec-plans/README.md` 的那一行，删掉连接 demo `design-docs/frontend/core-agent-connect-demo.html`，把设计规范的状态改成已发布。
