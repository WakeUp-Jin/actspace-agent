# 外部参考资料

这个目录沉淀值得长期放进仓库、供 Agent 直接读取的外部参考材料，应是经过筛选和整理的资料，不要把大段供应商文档原样塞进来。第三方视频截图、过期的调研草稿和已被设计文档取代的底稿不保留，需要时查 git 历史。

## 现有资料

- [DeepSeek Harness 自修改机制](dsh-self-modification-20261007.md)保留源码调研和验证记录。当时的设想与当前实现的取舍见[自进化方案](../design-docs/自进化的方案设计/README.md#事实来源)。
- [沙箱调研原稿](sandbox-research-20261022/README.md)记录 nono、DSH、Windows 方案与 Mac 性能实验。当前决策见[沙箱设计](../design-docs/execution-safety/agent-沙箱设计.md)。
- [脚本执行调研](script-execution-harness-survey-20261109.md)比较多个 Agent 系统如何让模型执行脚本。当前设计见[脚本执行](../design-docs/tool-system/agent-script-execution.md)。
- [MineContext 架构分析](minecontext-architecture-analysis.md)是外部源码研究，原始版本未记录。
- [Super Agent 设计探索](super-agent-design-20261031.md)保留用于对照的用户剪藏。先读文首的采纳范围，协作决策和跨实例边界分别指向现行设计。
