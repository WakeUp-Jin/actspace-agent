# @actspace/context-files

Harness 里的上下文文件插件，注入 Host 共享的 `context.texts`。配置默认 `{ bundles: [] }`；每项记录包名和产物 id，不保存机器上的路径。可选 `residentLimit` 以字符计。

A 包提供 manifest、配置和空 apply 骨架；B 包负责读取产物、解析和登记上下文文件，以及 Skill 来源。骨架不修改请求。
