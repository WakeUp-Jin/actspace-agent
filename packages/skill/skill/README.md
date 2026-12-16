# @actspace/skill

工作区插件调用 `registerSkillMethods` 登记 Skill 列表、安装和卸载。列表按已授权的工作区、服务数据目录、用户目录和禁用设置解析。客户端选好目录，再把绝对路径交给服务。卸载仅处理服务管理的安装目录。

安装、扩展列表和运行时通过 `src/skill-file.ts` 识别同一份文件头。支持 UTF-8 BOM 与 CRLF，Windows 还接受 `skill.md` 等文件名大小写变体。缺省标识取自上一级目录。选择空目录、无效文件或已有同名安装目录时，列表会保留原有内容并显示原因。

运行 `pnpm --filter @actspace/skill test`。
