# 发布记录说明

[功能发布记录](feature-release-notes.md)是官网更新日志的数据源，也供首页和桌面发布脚本读取。保留 `docs/releases/feature-release-notes.md` 的路径、历史日期和标题。它记录用户可感知的新功能、改进和问题修复。

## 内容边界

- 公开更新只回答“这次发生了什么变化”，不复制实现路径、测试数量、内部协议和重构过程。
- 纯内部重构、未完成的实验和没有用户可见影响的维护工作不进入 release。
- 详细实现继续记录在 `docs/histories/`、设计文档和 execution plan 中。
- Release 日期不等于正式版本号、Git tag 或远程发布通道；没有真实版本号时不得伪造 `v0.x.y`。

## Markdown 格式

- 按月份使用 `## YYYY-MM` 分组，最新月份放在最上面。
- 每个日期只写一次发布，使用 `### YYYY-MM-DD — 发布标题`。
- 同月内按日期倒序排列。
- 发布内容只使用以下三个可选分类：
  - `#### 新功能`
  - `#### 改进`
  - `#### 问题修复`
- 没有内容的分类直接省略；每个已出现的分类至少包含一个无序列表项。
- 列表项可以使用 inline code、强调和安全链接，不使用嵌套列表、表格或大段实现说明。

示例：

```md
## 2026-07

### 2026-07-28 — 图片生成与更清晰的模型体验

#### 新功能

- 主 Agent 可以生成图片，并把结果保存为会话产物。

#### 改进

- 模型长时间没有返回内容时会显示运行提示。

#### 问题修复

- 修复生成图片无法在开发态预览的问题。
```

## 写作方法

1. 先检查当期 `docs/histories/YYYY-MM/` 和 Git Log，确认真实完成范围。跨天补写时，从最新主线按合并记录逐项核对，再检查分支内的提交和当前工作区。不要只查某个作者或改过发布记录的提交。同一天不同分支的内容并入同一个日期，后续改动取代了先前的行为时，在新日期交代变化。
2. 把同一天的用户可见变化聚合成一个发布标题，不按 commit 或代码模块逐条复制。
3. 将全新能力放入“新功能”，现有体验与可靠性提升放入“改进”，可复现缺陷的修正放入“问题修复”。
4. 使用用户能观察到的结果描述变化；必要的技术名词可以保留，但不解释底层实现流水线。
5. 按[官网内容来源](../../apps/site/CONTENT_SOURCES.md)核对相关使用说明与[开发计划](../roadmap.md)，再按下节检查官网和桌面发布的使用方。

## 使用方与验证

- [站点解析器](../../apps/site/src/lib/releases/parse-release-notes.ts)按日期生成条目和锚点。[首页结尾](../../apps/site/src/components/home/Closing.astro)取第一条的标题、日期和更新页链接。检查最新条目能否从首页跳至 `/updates/#release-YYYY-MM-DD`，并留意标题中的新字形。
- [桌面发布脚本](../../scripts/desktop-release.mjs)将桌面版本去掉候选后缀后，与[双语发布信息](../../scripts/desktop-release-notes.json)的 `version` 对照。被选中的三级标题须以相应日期和 ` — ` 开头，并把无 `v` 前缀的三段版本号作为独立的空白分隔项。若版本为 `X.Y.Z-rc.1`，标题中的独立项应为 `X.Y.Z`。普通日期更新不必补版本号。
- 选中的版本条目要有中文正文，双语发布信息还要有英文正文和上一版本标签。[当前发布测试](../../scripts/test/desktop-release.test.mjs)也检查中文正文有「新功能」。若当期确无新功能，先协调更新约定和测试，不能为过检查添加虚构条目。

在仓库根目录运行以下检查。字体检查读取刚构建的页面，缺字时按[官网设计说明](../../apps/site/DESIGN.md)复核字体子集和备用分片。

```sh
pnpm check:docs
node scripts/desktop-release.mjs check-notes
pnpm --dir apps/site test
pnpm --dir apps/site check
pnpm --dir apps/site build
pnpm --dir apps/site fonts:check
```
